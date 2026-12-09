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
   +-------------+    GET /api/dashboard   |  - write alert to Redis      |
                          + notifications  +-------+--------------+-------+
                                                   |              |
                                        INSERT     v              v  HSET
                                             +---------+   +------------------+
                                             |Postgres |   | Redis            |
                                             | alerts  |   | alerts:SYM:above |
                                             | notif.  |   | alerts:SYM:below |
                                             +----+----+   +---------+--------+
                                                  ^                  |
                                                  |                  | HGETALL + compare
                                                  |                  v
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
| R3 fast cache | warm-up on engine start, write-through on create | `api/app/Support/PredisAlertCache.php`, `engine/src/cache/naive.js` |
| R4 matching | engine compares each price with that symbol's alerts | `engine/src/matcher.js` |
| R5 notification | engine writes the row, dashboard shows it | `engine/src/notifier.js`, `api/app/Http/Controllers/Api/NotificationController.php` |

## Redis keys

| Key | Type | Written by | Meaning |
| --- | --- | --- | --- |
| `alerts:{SYMBOL}:above` | Hash | API on create, engine on warm-up and removal | every active "notify me above X" alert for that symbol |
| `alerts:{SYMBOL}:below` | Hash | same | every active "notify me below X" alert |
| `price:{SYMBOL}` | String | simulator | last price seen, so the demo and the smoke test can read it |
| `engine:stats` | Hash | engine, once per second | prices/sec, comparisons/sec, lag, busy %, heartbeat |
| `prices` | Stream | simulator | the price feed the engine consumes |
| `triggers` | Stream | engine | alerts that just crossed, waiting to become notifications |

The Hash shape is the naive one on purpose: reading it means reading **every** alert
of that symbol, which is the cost T2 measures. The Phase 3 branch replaces these two
keys with Sorted Sets scored on the target price, so the engine can ask Redis for only
the alerts a price has already crossed.

## Postgres tables

| Table | Purpose |
| --- | --- |
| `alerts` | durable truth: `user_id, symbol, target_price, direction, status, created_at, triggered_at`, indexed on `(symbol, status)` |
| `notifications` | one row per delivered notification, with `latency_ms` measured from price produced to notification stored |
| `benchmark_runs` | the before/after numbers the benchmark page renders |

## One alert, end to end

1. The browser posts `{user_id, symbol, target_price, direction}`.
2. The API validates it, inserts the row into `alerts` (`status = 'active'`), then
   writes it into the Redis Hash for that symbol and direction.
3. The simulator publishes a price for that symbol to the `prices` stream.
4. The engine reads the price, reads that symbol's Hash, and compares.
5. On a crossing, the engine removes the alert from the cache and appends a trigger
   event to the `triggers` stream.
6. The notifier updates the alert to `triggered` and inserts the notification with
   its latency.
7. The dashboard's one-second poll picks the new row up and shows it in the feed.

Steps 2, 5 and 6 are exactly where the three deliberate failures live: two stores
that cannot share a transaction (T1), a full scan per price (T2), and an update with
no status guard (T3).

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
