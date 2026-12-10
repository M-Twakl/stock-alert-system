# The whole story, in order

One page. Read it top to bottom and you can explain the project without the code.

## What it does

A user says "tell me when Apple reaches 190 dollars". The system watches about two
thousand price updates a second across five thousand symbols and sends that user a
notification the moment Apple crosses 190. The target is under one second, ideally
tens of milliseconds.

## The four parts

* **The API (Laravel)** takes an alert and stores it in Postgres. That copy is the truth:
  it survives restarts and crashes.
* **Redis** holds the same active alerts in a shape the matching engine can read in
  microseconds. It is allowed to be a moment behind; Postgres is not.
* **The engine (Node)** reads prices in order, finds the alerts each price has crossed,
  and writes a notification row.
* **The dashboard** polls the API once a second and shows prices, lag, and the live feed
  of notifications.

## What broke

Three things, each a design decision that looks reasonable until it is under load.

**One. Redis goes down while an alert is being created.** The API saved to Postgres,
then tried Redis, and answered 500 when the second write failed. The alert was already
saved, so the client retried and the user ended up with two identical alerts. Postgres
and Redis cannot join one transaction, and the API was pretending they could.

**Two. One popular symbol with a hundred thousand alerts.** Every alert for a symbol sat
in one Redis Hash, and every price read the whole thing. One hundred thousand alerts
meant one hundred thousand comparisons per price, four hundred and forty thousand a
second, the engine pinned at 100% busy, and a price waiting almost four seconds before
anything looked at it. The engine never fell over; it just fell behind.

**Three. The same trigger delivered twice.** Delivery is at least once, so the same
event can arrive twice. Marking an alert as triggered had no guard on its current state,
so the second delivery wrote a second notification. Ten replays, ten notifications, one
crossing.

## What fixed it

**One. A transactional outbox.** The alert and a row in an `outbox` table are written in
one Postgres transaction, so the database can never hold one without the other. The API
answers 201 immediately and no longer depends on Redis. The request still tries the
cache; anything it could not deliver stays pending, and a worker copies it into Redis
when Redis answers. A client is never told to retry, so it never creates the duplicate.

**Two. A Sorted Set per symbol.** Alerts are stored in a Redis Sorted Set scored on the
target price, which is a list Redis keeps in order for you. To match a price the engine
asks "which alerts is this price past?" and gets back only those, then removes the ones
that fired. The work no longer grows with the number of alerts on a symbol.

**Three. A conditional update.** Claiming an alert is now
`update alerts set status = 'triggered' where id = ? and status = 'active'`, and the
notification is written only when that changed exactly one row, in the same transaction.
A duplicate matches nothing and writes nothing.

## The numbers

| What | Before | After |
| --- | --- | --- |
| One symbol with 100,000 alerts: comparisons per second | 448,430 | 0 |
| The same run: price waiting before it is looked at (median) | 2,061 ms | 7 ms |
| The same run: worst wait | 3,941 ms | 8 ms |
| The same run: engine busy | 100% | 37% |
| The same run: CPU of one core | 83% | 11% |
| Latency, price produced to notification stored (p50 / p99 / max) | seconds under load | 1 / 11 / 19 ms |
| Ten replays of one trigger | 10 notifications | 1 |
| Create an alert with Redis down | HTTP 500, alert saved, retry duplicates it | HTTP 201, alert saved, cache catches up |

## See it yourself

```bash
docker compose up -d --build                 # the whole stack
# open http://localhost:8000                 # dashboard
docker compose exec engine node scripts/load-test-t2.js      # the load test
docker compose exec engine node scripts/latency-run.js       # the histogram
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
docker compose exec engine node scripts/kafka-lag.js         # phase 5 only: consumer lag
docker compose exec engine node scripts/kill-engine.js       # phase 5 only: kill one engine
# open http://localhost:8000/benchmark       # before and after, side by side
# open http://localhost:8000/latency         # the distribution
```

## Where each piece lives

| Phase | Branch | What it adds |
| --- | --- | --- |
| 1 | `main` (tag `phase-1-naive`) | The working baseline |
| 2 | `phase-2-broken` | The three failures, reproduced and measured |
| 3 | `phase-3-fixed` | Outbox, Sorted Set, conditional update |
| 4 | `phase-4-measure` | Latency histogram, report page, these numbers |
| 5 | `phase-5-kafka` | Kafka in place of the Redis streams: prices by symbol, engine as a consumer group, a separate notification service, outbox to Kafka, dead letter topic |

## What I would do next

The Redis streams are the piece that does not scale past one machine's worth of
partitions, so phase 5 swaps them for Kafka: prices by symbol across partitions, the
engine as a consumer group, and a separate service consuming triggered alerts. The rest
of the system does not change, because only one module knows how prices arrive.

That last part is the thing to point at. Every phase kept the stream-aware code in
`engine/src/broker.js`, so phase 5 added a Kafka version behind the same four methods
and changed nothing in the matcher, the notifier or the API. Two engines now split the
partitions, and killing one mid-flight loses nothing: the offset is committed after the
work, and claiming an alert is a conditional update, so a replay writes no second
notification. `scripts/kill-engine.js verify` prints that count.
