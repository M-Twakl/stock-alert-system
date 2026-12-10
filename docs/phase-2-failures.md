# Phase 2: reproduce the three failures

This branch is the naive baseline. Nothing is fixed here, on purpose.

`docs/phase-3-fixes.md` runs the same three demos on the fixed branch and explains each
fix, with the before and after numbers.

Each failure below has one command you run, and one thing to look at. Run them in
order, take a screenshot of each, then switch to the `phase-3-fixed` branch and run
the same three again.

Everything is a `docker compose` command, so it works the same on Windows, macOS and
Linux. Nothing needs to be installed on the laptop.

**Start from a clean slate**, especially if you just switched to this branch:

```bash
docker compose down -v && docker compose up -d --build
```

The numbers below assume an empty stream and an empty database. If you leave the
volumes from an earlier run in place, the baseline looks broken before you have done
anything: a stream already 200,000 long, engine lag around 100 seconds, notifications
with minute-long latencies. `-v` drops those volumes, and it also drops the numbers the
benchmark page recorded, so take the screenshots you need first.

---

## T1: Redis goes down while an alert is being created

**The idea.** The API saves the alert in Postgres, then copies it into Redis. Those
are two separate saves. If the second one fails, the first one already happened.

```bash
docker compose stop redis
```

The Redis pill on the dashboard turns red. The page keeps working.

Now create an alert twice, the way a client would after seeing an error:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
```

**What you should see.** Both requests fail, and the last lines of each one show the
alert sitting in Postgres anyway:

```
request 1/1: HTTP 500 - alert_created_but_cache_write_failed
            detail: Connection refused
...
alerts for AAPL above 190 in Postgres: 2
  #1  AAPL  above  190  active
  #2  AAPL  above  190  active
```

One user, one intent, two alerts. Both will fire, so the user gets two notifications
for one price crossing.

```bash
docker compose start redis
```

The engine notices its consumer group is gone, recreates it, and reloads the active
alerts from Postgres. You can watch that happen:

```bash
docker compose logs -f engine
```

**Screenshot:** the red Redis pill, then the "alerts in Postgres: 2" output.

**The fix, on `phase-3-fixed`.** One Postgres transaction writes the alert and an
outbox row together. The API answers 201 straight away, so the client is never told to
retry, and the duplicate above stops happening on its own. A worker moves the row into
Redis when Redis is available.

Note what the fix does not do: if you run those two commands again on the fixed branch
you still get two alerts, because two requests are two separate intents. The bug was
never "the server allows two alerts"; it was "the server answered 500 after saving the
first one", which made the second request look necessary.

---

## T2: one popular symbol with 100,000 alerts

**The idea.** The cache keeps every alert for a symbol in one Redis dictionary. To
check a price, the engine reads the whole dictionary and compares. With 100,000 alerts
on one symbol, every single price means 100,000 comparisons.

One command does the whole test: it creates the alerts, pushes prices at that symbol,
and prints the numbers.

```bash
docker compose exec engine node scripts/load-test-t2.js
```

It takes about a minute. **What you should see** looks like this (the exact numbers
depend on the laptop):

```
---------------- T2 result ----------------
alerts on LOADTEST          100,000
prices pushed              100 (5/s)
engine throughput          1,604 prices/s (all symbols)
comparisons per second     399,202 median, 400,400 peak
engine lag                 2,257 ms median, 4,034 ms peak
engine busy                100% of the time
engine cpu                 81% of one core
lag 10s after the run      16 ms
-------------------------------------------
The engine fell behind: a price waited up to 4,034 ms before it was even looked at.
```

Read it like this:

* **comparisons per second**: 400,000. The engine does 400,000 price-versus-alert
  comparisons every second, and almost none of them can match.
* **engine busy**: 100% of the time. There is nothing left for anything else.
* **engine lag**: a price waited up to 4 seconds before the engine looked at it. The
  brief asks for the alert to arrive in under one second, so this already misses it.
  Push more prices and the number grows.

The same run also fills in the benchmark page: open <http://localhost:8000/benchmark>.

Remove the test data when you are done:

```bash
docker compose exec engine node scripts/load-test-t2.js --cleanup
```

**Screenshot:** the T2 result block above, and the benchmark page after it.

**The fix, on `phase-3-fixed`.** Alerts go into a Redis Sorted Set per symbol, ordered
by the target price. The engine asks Redis "which alerts are at or below this price?"
and Redis answers with the two or three that qualify. Same command: comparisons per
second go from ~450,000 to 0, and peak lag from ~3.9 s to ~8 ms.

---

## T3: the same trigger arrives twice

**The idea.** Delivery is at least once, so the same event can be handled twice. The
step that marks an alert as triggered has no guard on the current status, so a second
handling writes a second notification.

First, create one alert and let it fire, so you have an alert id to work with. Click
**Trigger a demo alert** on the dashboard, or run:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
```

Take the alert id from the dashboard table, then replay the same trigger ten times:

```bash
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
```

**What you should see:**

```
alert #1: AAPL above 190, notifications so far: 1
replaying the same trigger 10 times onto the "triggers" stream

notifications for alert #1: 1 before, 11 after (10 new)
One trigger event was handled more than once: that is T3 in the naive implementation.
```

Ten notifications for one crossing. In the live feed on the dashboard you can watch all
ten arrive.

**Screenshot:** that output, and the feed with the repeated lines.

**The fix, on `phase-3-fixed`.** The update becomes
`UPDATE alerts SET status='triggered' WHERE id = ? AND status = 'active'`, and the
notification is written only when exactly one row changed. Same replay: `1 before,
1 after (0 new)`.

---

## After all three

The dashboard at <http://localhost:8000> is the summary: alerts in Postgres, alerts in
the Redis cache, notifications sent, comparisons per second, engine lag.

Before switching to `phase-3-fixed`, take the stack down without `-v`:

```bash
docker compose down && docker compose up -d --build
```

No `-v` here on purpose. The naive benchmark run you just recorded lives in Postgres, and
the fixed run is compared against it on <http://localhost:8000/benchmark>. `-v` would
delete that row and leave the after column with nothing to sit next to. Redis has no
volume, so a plain `down` still starts the stream and the cache empty.

Use `docker compose down -v && docker compose up -d --build` only when the demo is over
and you want to start again from nothing: that drops the database volume (counters and
alert ids back to zero) and the recorded benchmark runs with it.

## What is broken, in one table

| Failure | What you see | Why | Fixed by |
| --- | --- | --- | --- |
| T1 | HTTP 500, then two identical alerts | Postgres and Redis cannot be saved in one transaction | transactional outbox |
| T2 | 400,000 comparisons/s, 100% busy, seconds of lag | every price reads every alert of that symbol | Sorted Set plus `ZRANGEBYSCORE` |
| T3 | ten notifications for one crossing | the status update has no `AND status = 'active'` guard | conditional update, notify only when one row changed |

## Why the load test works on both branches

`engine/scripts/load-test-t2.js` only talks to the API and to the engine's stats hash
in Redis. It never touches the cache shape itself, so the same command runs on the
naive branch and on the fixed branch, which is what makes the before and after numbers
comparable.

The alerts it creates use their own symbol (`LOADTEST`) and user id (`999999`), so they
never mix with demo alerts, and `--cleanup` removes exactly them.
