# Real-Time Stock Price Alert System

A user says "notify me when AAPL reaches $190". The system has to notice the price
crossing that line within a second, while carrying the scale the brief asks for:
5,000 symbols, 5 million users, about 2,000 price updates per second.

The project is built in the phases the brief describes, and all five are done, one per
branch. `main` is the naive baseline and it runs end to end. `phase-2-broken` is the
same baseline plus the scripts that reproduce the three failures and record their
numbers. `phase-3-fixed` fixes all three. `phase-4-measure` adds the latency histogram,
the written comparison and the before/after numbers.

**This branch is `phase-5-kafka`**: everything above, with Kafka in place of the Redis
Streams, the engine as a consumer group, and matching and notification as separate
services. Where a command differs on this branch, the README says so inline.

## What runs today

| Path | Component | Responsibility |
| --- | --- | --- |
| R1 | `api/` (Laravel 12) | `POST /api/alerts` validates and stores alerts durably in Postgres |
| R2 | `simulator/` (Node) | Random walk over 5,000 symbols, ~2,000 prices/sec into the Redis Stream `prices` (the Kafka topic `prices` on this branch) |
| R3 | `api/` + `engine/` | Active alerts cached in Redis; the engine warms the cache from Postgres on startup |
| R4 | `engine/` (Node) | Reads `prices` in order, matches each price against that symbol's alerts, emits `triggers` (the Kafka topic `alerts.triggered` on this branch) |
| R5 | `engine/` | Writes a `notifications` row and measures price-produced to notification-stored latency (on this branch the separate `notifier` service writes it) |
| R6 | `outbox` service | Moves alerts that could not reach Redis into the cache, retrying until Redis answers (on this branch: `outbox-publisher` puts the row on `alerts.created`, `cache-writer` puts it in the cache) |

One `docker-compose.yml` wires it together: Postgres, Redis, the API, the matching
engine, the price simulator and the outbox worker. On this branch it also starts Kafka,
a second engine instance, the notification service, the outbox publisher and the cache
writer.

## Requirements

Docker Desktop, and nothing else. No PHP, Node or Postgres install is needed on the
host; every service runs in a container.

## Run it

```bash
docker compose up -d --build
```

Then open <http://localhost:8000>.

The first build takes a few minutes because the API image installs Composer
dependencies. Later starts are quick.

On the demo laptop there is a short-command wrapper for the common steps, which also
prints what it is about to do:

```powershell
.\demo.ps1 status
.\demo.ps1 up
.\demo.ps1 alert AAPL 190 above
.\demo.ps1 fixed
```

`docs/demo-script.md` lists every subcommand and the raw `docker compose` command behind
each one.

```bash
docker compose ps                 # what is running
docker compose logs -f engine     # matching engine output
docker compose logs -f api        # API output
docker compose down               # stop everything (keeps the database volume)
docker compose down -v            # stop and wipe the database too
```

## What you should see

On the dashboard at <http://localhost:8000>:

* **Postgres up**, **Redis up**, **Engine up** pills.
* After about five seconds: `Prices / sec` around 2,000 and `Engine lag` in the low
  tens of milliseconds.
* **Trigger a demo alert** creates an alert a hair away from the current price of a
  well-known symbol. Within a second or two a notification appears in the live feed,
  with the engine latency next to it.

The dashboard polls the API once per second. Notifications themselves do not wait for
the poll: the engine writes them the moment a price crosses an alert, and the poll
only redraws the screen.

## Check the pipeline end to end

```bash
docker compose exec engine node scripts/smoke-test.js
```

It reads the current AAPL price from Redis, creates an alert through the API that the
next price update must cross, then waits for the notification. Exit code 0 means the
whole path worked: API, Postgres, Redis, engine, notifications table.

## Phases and branches

Each phase is a git branch, so switching between the naive and the fixed version is a
`git checkout`, with no code edited by hand.

```bash
git branch -a        # what this checkout has
git log --oneline    # what has been built so far
```

| Branch | Content | Status |
| --- | --- | --- |
| `main` (tag `phase-1-naive`) | Phase 1 baseline: API, Postgres, Redis Hash cache, engine, simulator, dashboard | ready |
| `phase-2-broken` | The same baseline plus the reproduction scripts: T1, T2 and T3 with their numbers recorded | ready |
| `phase-3-fixed` | Outbox, Sorted Set, idempotent updates: the same three demos, showing the fix | ready |
| `phase-4-measure` | The latency histogram, the finished report page and the README with the before/after numbers | ready |
| `phase-5-kafka` | Kafka bonus: prices topic by symbol, consumer group, separate notification service, outbox to Kafka, dead letter topic | ready |

Switching branches is not enough on its own: start the new branch from a clean slate.

```bash
git checkout phase-2-broken
docker compose down -v && docker compose up -d --build
```

`-v` throws away the volumes, and without it the previous branch's stream data and
database rows are still there. The naive baseline then looks broken for the wrong
reason: the stream is already 200,000 long, engine lag reads about 100 seconds, and a
new notification shows a latency of a minute or more, all of it left over rather than
produced by the branch you just switched to.

Which one to use depends on what you are doing. For a clean start, `-v` is right. For the
mid-demo switch from `phase-2-broken` to `phase-3-fixed`, use a plain `docker compose
down` instead, because the recorded benchmark runs live in Postgres and the benchmark page
needs both columns; Redis has no volume, so the stream and the cache empty themselves
anyway.

The other branches are created as each phase lands. Because
the phases are branches, the fixed version never ships half-built code that looks
finished, and a reviewer can read the diff between "before" and "after" as a normal
`git diff main phase-3-fixed`.

The dashboard shows which implementation is running in the top right corner.

## The three deliberate failures

These are the point of the exercise. Each one is reproduced first, then fixed, and the
before/after numbers land on the benchmark page.

* `docs/phase-2-failures.md` reproduces all three on the naive baseline.
* `docs/phase-3-fixes.md` runs the same commands on `phase-3-fixed` and explains each
  fix, with the before and after numbers.

Short version below. The commands run on this branch too, except the one marked
"phase-3-fixed only". The numbers are from `phase-3-fixed` on this machine.

**T1 - Redis goes down.** On the naive branch the API writes Postgres, then Redis, and
those two cannot share a transaction: with Redis stopped the row is already committed
but the request answers 500, so the client retries and the alert exists twice. Fixed
with a transactional outbox: the alert and an outbox row commit together, the API
answers 201, and a worker delivers the row when Redis is back.

```bash
docker compose stop redis
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
# 201, alert #1 created. Phase 2 answered 500 here, with the alert already saved.
docker compose exec postgres psql -U stock -d stock_alerts \
  -c "select alert_id, attempts, processed_at, left(last_error, 40) from outbox"
docker compose start redis
docker compose logs -f outbox     # delivered 1 rows (total 1, pending 0)
#   ^ phase-3-fixed only: the php worker is not started on this branch.

# On this branch the same row is delivered in two steps:
docker compose logs -f outbox-publisher   # published 1 rows (total 1)
docker compose logs -f cache-writer       # cached 1 alerts so far
docker compose exec postgres psql -U stock -d stock_alerts \
  -c "select alert_id, published_at is not null as on_topic, processed_at is not null as in_cache from outbox"
```

**T2 - Load makes the engine fall behind.** On the naive branch one Redis Hash per
symbol means every price reads every alert of that symbol: 100,000 alerts on one symbol
turns into ~450,000 comparisons per second, the engine pegged at 100% busy and seconds
of lag. Fixed with a Sorted Set scored on the target price plus `ZRANGEBYSCORE`, which
brings the same run down to ~8 ms of lag and 37% busy.

```bash
docker compose exec engine node scripts/load-test-t2.js
# creates 100,000 alerts on one symbol, pushes prices at it, prints comparisons per
# second, engine lag, busy % and CPU, and records the numbers on the benchmark page
docker compose exec engine node scripts/load-test-t2.js --cleanup
```

**T3 - Duplicate trigger events.** Delivery is at least once, so the same trigger can
arrive twice and the user gets two notifications. Fix: the conditional update
`WHERE id = ? AND status = 'active'`, and notify only when exactly one row changed.

```bash
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
# naive:                    1 before, 11 after (10 new)
# after the fix (phase-3-fixed and later): 1 before, 1 after (0 new)
```

## Latency

The brief asks for an alert to arrive in under a second, ideally tens of milliseconds.
Every notification row stores `latency_ms`: the moment the price was produced to the
moment the notification was stored. One command fills the histogram:

```bash
docker compose exec engine node scripts/latency-run.js
```

It creates 200 alerts a cent apart above a known price, walks the price up through
them, then prints the distribution and records p50/p95/p99 on the report page. The
same numbers are drawn as bars at <http://localhost:8000/latency>.

Measured on this stack, with the simulator's ~2,000 prices/second running:

| | min | p50 | p90 | p95 | p99 | max | under 1 s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| latency (price produced to notification stored) | 0 ms | 1 ms | 2 ms | 6 ms | 11 ms | 19 ms | 200 of 200 |

Remove the run's rows again with `--cleanup`. On the naive branch there is no
equivalent measurement, because under the T2 load the price waited 2-4 seconds in the
queue before the engine even looked at it; that number is in the T2 table above.

## Project layout

```
stock-alert-system/
├─ docker-compose.yml          one command brings up the whole stack
├─ .env.example                optional overrides (rates, ports)
├─ api/                        Laravel 12 API, dashboard and benchmark report
│  ├─ app/Contracts/AlertCache.php     cache interface (Sorted Set since phase-3-fixed)
│  ├─ app/Support/PredisAlertCache.php the Redis Sorted Set implementation
│  ├─ app/Services/AlertService.php    alert + outbox in one transaction, then the cache
│  ├─ app/Services/AlertOutbox.php     deliver pending outbox rows to Redis
│  ├─ app/Console/Commands/OutboxWork.php  the worker the `outbox` container runs
│  │                                   (not started on phase-5-kafka)
│  ├─ app/Http/Controllers/Api/        alerts, notifications, dashboard, benchmarks
│  ├─ database/migrations/             alerts, notifications, outbox, benchmark_runs
│  ├─ resources/views/                 dashboard and benchmark pages (Blade)
│  └─ tests/                           API and page tests
├─ engine/                     matching engine
│  ├─ src/broker.js                    the only file that knows about streams
│  ├─ src/cache/sorted.js              Sorted Set per symbol (the T2 fix)
│  ├─ src/matcher.js                   price -> matching alerts -> trigger events
│  ├─ src/notifier.js                  trigger -> status update -> notification row
│  ├─ src/stats.js                     prices/sec, comparisons/sec, lag, busy %
│  ├─ scripts/smoke-test.js            end-to-end check
│  ├─ scripts/create-alert.js          create alerts through the API, show what landed
│  ├─ scripts/replay-trigger.js        replay one trigger N times (the T3 demo)
│  ├─ scripts/load-test-t2.js          100k alerts on one symbol plus a price generator
│  └─ test/                            unit tests, run with `npm test`
├─ simulator/                  price generator
└─ docs/
   ├─ architecture.md          the four paths, the keys, the Kafka seams
   ├─ phase-2-failures.md      one command per failure, with what to expect
   ├─ phase-3-fixes.md         the same commands on phase-3-fixed, and each fix
   └─ demo-script.md           how to demo it and what to screenshot
```

## API

```bash
# create an alert
curl -X POST http://localhost:8000/api/alerts \
  -H 'Content-Type: application/json' \
  -d '{"user_id":1001,"symbol":"AAPL","target_price":190.5,"direction":"above"}'

# list alerts (filters: symbol, user_id, status, limit)
curl 'http://localhost:8000/api/alerts?symbol=AAPL&limit=10'

# seed many alerts in one request (used by the load test)
curl -X POST http://localhost:8000/api/alerts/bulk \
  -H 'Content-Type: application/json' \
  -d '{"user_id":999999,"symbol":"LOADTEST","direction":"above","target_prices":[10000.01,10000.02]}'

# what the engine produced
curl 'http://localhost:8000/api/notifications?limit=20'

# dashboard state: Postgres counts, Redis state, engine stats, recent rows
curl http://localhost:8000/api/dashboard

# health (503 when Redis is unreachable, which is the T1 demo)
curl -i http://localhost:8000/api/health

# record a before/after number for the benchmark page
curl -X POST http://localhost:8000/api/benchmarks \
  -H 'Content-Type: application/json' \
  -d '{"phase":"phase-2","scenario":"T2","mode":"naive","metric":"engine lag","value":18000,"unit":"ms"}'
```

## Configuration

Set these in `.env` (copy `.env.example`) or override per run. Every one has a working
default, so `.env` is optional.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PRICE_RATE` | `2000` | prices produced per second |
| `SYMBOL_COUNT` | `5000` | size of the symbol universe |
| `API_PORT` | `8000` | host port for the API and dashboard |
| `POSTGRES_PORT` | `5432` | host port for Postgres |
| `REDIS_PORT` | `6379` | host port for Redis |

## Tests

```bash
# API and pages (runs against an in-memory SQLite database, no containers needed)
cd api && php artisan test

# engine logic
cd engine && npm test
```

Inside Docker, without installing PHP or Node on the host:

```bash
docker compose exec api php artisan test
docker compose exec engine npm test
```

## Troubleshooting

**A port is already in use.** Change `API_PORT`, `POSTGRES_PORT` or `REDIS_PORT` in
`.env` and run `docker compose up -d` again. If you move the API port, use it in the
URLs above.

**The dashboard says Redis is down.** That is the T1 demo, not a crash: check
`docker compose ps redis` and start it with `docker compose start redis`. The engine
keeps retrying; when Redis answers again it recreates its consumer group and reloads
the active alerts from Postgres, so matching resumes without a restart.

**No notifications appear.** Check, in order: `docker compose logs -f simulator`
(prices being emitted), `docker compose logs -f engine` (the warm-up line, then matched
triggers), and the **Engine** pill on the dashboard. The engine waits for the API's
migrations before it starts, so give it a few seconds after a cold start.

**The dashboard counters freeze.** The API runs on PHP's built-in server with 8
workers. That is fine for a laptop demo and not intended for production traffic.

## Phase 5: Kafka

`phase-5-kafka` puts Kafka in place of the Redis Streams. It is the same dashboard, the
same three fixes and the same numbers; what changes is how the pieces talk to each other.

```bash
git checkout phase-5-kafka
docker compose up -d --build
docker compose exec engine node scripts/kafka-lag.js      # consumer lag per group
docker compose exec engine node scripts/kill-engine.js    # failover test
```

- `prices` has 12 partitions, keyed by symbol, so one symbol keeps its order. The
  dashboard adds up every engine instance, so its prices/sec is the whole system (two
  engines each see about half the feed, and the row says how many are running). Busy is a
  share of each instance's handler capacity, averaged; cpu is the total across engines.
- `engine` and `engine-2` are one consumer group. Stop one and the other takes its
  partitions; `kill-engine.js verify` counts what was delivered and checks nothing was
  lost or duplicated.
- `alerts.triggered` is consumed by a separate `notifier` container, so matching and
  delivery are separate services.
- The outbox publishes to `alerts.created`, and a `cache-writer` container feeds the
  Redis cache from that topic.
- A message that fails three times goes to `alerts.dlq` with its original topic,
  partition and offset instead of blocking the partition.

Only `engine/src/broker.js` had to change to swap the transport, which is what the
earlier phases were shaped for. The load test, the latency run and the trigger replay
from phases 2 to 4 still work unchanged: they publish through `engine/scripts/lib/publish.js`,
which writes to the Redis stream on the earlier branches and to the Kafka topic on this
one. `docs/phase-5-kafka.md` has the details and the troubleshooting.

## Where the code lives

`docs/architecture.md` maps every requirement (R1-R6, T1-T3, B1-B5) onto the file that
implements it, for each branch.
