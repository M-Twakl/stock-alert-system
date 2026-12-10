# Architecture

Five processes, two data stores, one rule behind all of it:

> **Postgres holds the truth. Redis holds the speed.**

Every alert a user creates exists in Postgres before anything else happens, because
that is the copy that survives a restart. Redis holds the same alerts in a shape the
matching engine can read in microseconds, and it is allowed to be wrong for a moment
(Phase 1 makes "wrong for a moment" into a real bug on purpose).

```
                          ~2,000 prices / second
   +-------------+         5,000 symbols          +---------------------+
   |  simulator  | -----------------------------> |  Redis Stream       |
   |   (Node)    |                                |  "prices"           |
   +-------------+                                +----------+----------+
                                                             |
                                                             | XREADGROUP (in order)
                                                             v
   +-------------+    POST /api/alerts    +------------------------------+
   |  browser    | ----------------------> |  api (Laravel 12)            |
   |  dashboard  | <---------------------- |  - validate + store alert    |
   +-------------+    GET /api/dashboard   |  - alert + outbox in one tx  |
                          + notifications  |  - try the cache, else leave |
                                           +-------+--------------+-------+
                                                   |              |
                                        INSERT     v              v  ZADD
                                             +---------+   +------------------+
                                             |Postgres |   | Redis            |
                                             | alerts  |   | alerts:SYM:above |
                                             | notif.  |   | alerts:SYM:below |
                                             | outbox  |   | alerts:SYM:data  |
                                             +----+----+   +---------+--------+
                                                  ^                  |
                                    outbox worker |                  | ZRANGEBYSCORE
                                    (own process) |                  v
                                                  |        +---------------------+
                                                  |        |  engine (Node)      |
                                                  |        |  match -> trigger   |
                                                  |        +----------+----------+
                                                  |                   |
                                                  |                   | XADD "triggers"
                                                  |                   v
                                                  |        +---------------------+
                                                  |        | Redis Stream        |
                                                  |        | "triggers"          |
                                                  |        +----------+----------+
                                                  |                   |
                                                  |    XREADGROUP     |
                                                  +-------------------+
                                                     UPDATE + INSERT notification
```

## The four paths

| Path | Who does it | Where it lives |
| --- | --- | --- |
| R1 alert intake | `POST /api/alerts` validates and stores | `api/app/Http/Controllers/Api/AlertController.php`, `api/app/Services/AlertService.php` |
| R2 price intake, ordered per symbol | simulator writes, engine reads | `simulator/src/index.js`, Redis Stream `prices` |
| R3 fast cache | warm-up on engine start, write-through on create | `api/app/Support/PredisAlertCache.php`, `engine/src/cache/sorted.js` |
| R6 cache delivery | outbox worker moves pending rows into Redis | `api/app/Services/AlertOutbox.php`, `api/app/Console/Commands/OutboxWork.php` |
| R4 matching | engine compares each price with that symbol's alerts | `engine/src/matcher.js` |
| R5 notification | engine writes the row, dashboard shows it | `engine/src/notifier.js`, `api/app/Http/Controllers/Api/NotificationController.php` |

## Redis keys

| Key | Type | Written by | Meaning |
| --- | --- | --- | --- |
| `alerts:{SYMBOL}:above` | Sorted Set, score = target price | API on create, engine on warm-up and removal | every active "notify me above X" alert for that symbol, ordered by target |
| `alerts:{SYMBOL}:below` | Sorted Set, score = target price | same | every active "notify me below X" alert, ordered by target |
| `alerts:{SYMBOL}:data` | Hash | same | the alert itself (user, symbol, target, direction), field = alert id |
| `price:{SYMBOL}` | String | simulator | last price seen, so the demo and the smoke test can read it |
| `engine:stats` | Hash | engine, once per second | prices/sec, comparisons/sec, lag, busy %, heartbeat |
| `prices` | Stream | simulator | the price feed the engine consumes |
| `triggers` | Stream | engine | alerts that just crossed, waiting to become notifications |

The Sorted Sets are the T2 fix. Scored on the target price, they answer "which of
these alerts has the price already reached?" with one `ZRANGEBYSCORE` per direction:
`-inf price` for "above", `price +inf` for "below". Phase 1 used a Hash instead and
read every alert of the symbol on every price; phase 2 measured what that costs.

## Postgres tables

| Table | Purpose |
| --- | --- |
| `alerts` | durable truth: `user_id, symbol, target_price, direction, status, created_at, triggered_at`, indexed on `(symbol, status)` |
| `notifications` | one row per delivered notification, with `latency_ms` measured from price produced to notification stored |
| `outbox` | one row per alert that still has to reach Redis: `alert_id, payload, attempts, available_at, processed_at`. Written in the same transaction as the alert (T1 fix) |
| `benchmark_runs` | the before/after numbers the benchmark page renders |

## One alert, end to end

1. The browser posts `{user_id, symbol, target_price, direction}`.
2. The API validates it and, in **one** Postgres transaction, inserts the alert
   (`status = 'active'`) and an outbox row that says "this alert still has to reach
   Redis". The response is 201 and does not depend on Redis.
3. The same request then tries the cache. If Redis answers, the outbox row is marked
   processed. If it does not, the row stays pending and the outbox worker delivers it
   as soon as Redis is back.
4. The simulator publishes a price for that symbol to the `prices` stream.
5. The engine reads the price and asks Redis which alerts that price has reached
   (`ZRANGEBYSCORE` per direction), then reads the details of those few.
6. On a crossing, the engine removes the alert from the set and appends a trigger
   event to the `triggers` stream.
7. The notifier claims the alert with `update ... where id = $1 and status = 'active'`
   and inserts the notification only when that changed exactly one row.
8. The dashboard's one-second poll picks the new row up and shows it in the feed.

Steps 2-3, 5-6 and 7 are where the three deliberate failures lived: two stores that
cannot share a transaction (T1), a full scan per price (T2), and an update with no
status guard (T3). Each one is fixed on this branch and written up in
`docs/phase-3-fixes.md`.

## Where Kafka plugs in (bonus phase)

The code already separates the two edges Kafka replaces, so the bonus is a swap
rather than a rewrite:

| Bonus item | Today | Kafka version |
| --- | --- | --- |
| B1 prices topic | `prices` stream, read with `XREADGROUP` | `prices` topic, 12 partitions, keyed by symbol so one symbol always lands on one partition |
| B2 alert events topic | `triggers` stream, consumed in the same process | `alerts.triggered` topic plus a separate notification service |
| B3 outbox to Kafka | API writes Postgres then Redis | outbox worker publishes to `alerts.created`, a small consumer writes Redis |
| B4 reliability | `XACK` after processing, at-least-once | commit offsets after processing, plus `alerts.dlq` and consumer-lag monitoring |
| B5 scaling | one engine consumer | engine instances in a consumer group, partitions shared between them |

`engine/src/broker.js` is the only file that knows how prices arrive and how triggers
leave. The matcher, the notifier and the cache never touch a stream directly, so the
Kafka branch changes one module plus the compose file.

### How `phase-5-kafka` actually implements it

| Bonus item | File | What it does |
| --- | --- | --- |
| B1 prices topic | `engine/src/broker/kafka.js`, `simulator/src/index.js` | 12 partitions keyed by symbol; the simulator produces, the engine consumes in group `engine` |
| B2 alert events topic | `engine/src/notifier-service.js` | consumes `alerts.triggered`, writes the notification row; the engine no longer writes notifications on this branch |
| B3 outbox to Kafka | `engine/src/outbox-publisher.js`, `engine/src/cache-writer.js` | unpublished outbox rows to `alerts.created`, then the cache writer fills the Sorted Set and marks `processed_at` |
| B4 reliability | `engine/src/kafka.js`, `engine/src/kafka-payload.js` | commit after processing, `alerts.dlq` with original coordinates after 3 failed attempts, lag per group |
| B5 scaling | `docker-compose.yml` | `engine` and `engine-2` in one consumer group; `scripts/kill-engine.js` proves the rebalance |

`engine/src/kafka-payload.js` holds the three message shapes that cross a topic
boundary, with no broker import, so they are testable without a running Kafka
(`engine/test/kafka-payload.test.js`).

## Design decisions worth knowing

* **Predis, not the PHP Redis extension.** Pure PHP, so the image does not have to
  compile `phpredis`. The API writes one key per alert; it is not the hot path.
* **`php artisan serve` with 8 workers.** One container instead of nginx plus php-fpm,
  which keeps the laptop setup to a single `docker compose up`. It is a development
  server, and the README says so.
* **The dashboard polls.** A one-second `fetch` instead of WebSockets or SSE, so there
  is no second server to keep alive. The notification path itself is push: the engine
  writes the row the instant a price crosses.
* **Two streams, not one.** Matching and delivery are already separate, which is what
  makes T3 reproducible by replaying a trigger, and what B2 needs anyway.
* **The outbox is a table, not a queue.** A row is written in the same transaction as
  the alert, so the two can never disagree. Delivery is at least once, which is fine:
  the cache write is idempotent, and the alert itself already exists once.
* **Alert ids are the Sorted Set members, not JSON blobs.** If the API and the engine
  serialised floats slightly differently they would create two members for one alert,
  and the duplicate would fire a second time. An id cannot drift.
* **The request still tries Redis first.** The outbox guarantees delivery, but waiting
  for a worker would make the cache lag behind by a poll interval on every create.
  Trying inline and falling back to the worker keeps the fast path fast and the slow
  path correct.
