# Demo script

A walkthrough for showing the system to a client from your laptop, in the order that
tells the story best. Every command below works on Windows PowerShell, macOS and
Linux: the scripts run inside the engine container, so nothing has to be installed on
the host.

Acts 1 to 4 work on `phase-2-broken` (they show the failures) and on `phase-3-fixed`
(they show the fix). Act 5 is the payoff: the same commands on the fixed branch, next
to the before numbers on the benchmark page.

## Before the demo

```bash
docker compose up -d --build
docker compose ps            # postgres, redis, api, outbox, engine, simulator all Up
```

Open <http://localhost:8000> and leave it on the big screen. Wait until `Prices / sec`
shows about 2,000 and `Engine lag` is small. That is the stack warmed up.

Keep a second terminal open for commands, and a third tab on
<http://localhost:8000/benchmark>.

## Act 1 - one alert, end to end (about 2 minutes)

Say: *"A user asks to be told when AAPL goes above 190. Watch how long it takes."*

Click **Trigger a demo alert**. A line appears in **Live notifications** within a
second or two, with the latency on the right (a few tens of milliseconds).

Point at the numbers on the dashboard:

* **Active alerts (Postgres)**: the durable copy.
* **Alerts in Redis cache**: the copy the engine matches against.
* **Notifications sent**: one row per alert delivered.
* **Prices / sec**: the simulator pushing about 2,000 prices per second across 5,000
  symbols.
* **Engine lag**: how far behind the engine is. At this load it is tiny. Act 4 makes
  it large on purpose.

Screenshot: the full dashboard right after a notification arrives.

## Act 2 - T1: Redis goes down (about 3 minutes)

Say: *"The API writes to two places, Postgres and Redis, and those two cannot be
saved together. Let me show you what that costs."*

```bash
docker compose stop redis
```

The **Redis** pill turns red and the cache counters show `n/a`. The dashboard keeps
working: it is designed to survive exactly this.

Now create an alert:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
```

It prints `HTTP 500`. Then it prints what is in Postgres: **the alert is there
anyway**. The caller was told the request failed, so the caller retries:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
```

Two rows now. One user request, two alerts, and a notification for each once Redis
comes back.

```bash
docker compose start redis
```

When Redis comes back, the engine notices its consumer group is gone, recreates it and
reloads the active alerts from Postgres (that line shows up in
`docker compose logs -f engine`). Nothing is lost except the duplicate: the alert is
already in the durable copy.

Screenshots: the red Redis pill, and the two-line "alerts in Postgres: 2" output.

The fix, in Phase 3: one Postgres transaction writes the alert **and** an outbox row,
the API answers 201 immediately, and a worker delivers to Redis whenever Redis is
available. Same demo, one row instead of two.

## Act 3 - T3: the same trigger arrives twice (about 2 minutes)

Say: *"Delivery is at least once. The same event can show up twice. What happens to
the user?"*

Pick an alert id from the dashboard table, then:

```bash
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
```

It prints `1 before, 11 after (10 new)`: ten notifications for one crossing, because
the update that marks the alert triggered has no status guard.

Screenshot: that output, and the feed full of identical notifications.

The fix, in Phase 3: `UPDATE alerts SET status='triggered' WHERE id = ? AND status =
'active'`, and notify only when exactly one row changed. Same replay, one
notification.

## Act 4 - T2: load makes the engine fall behind (about 3 minutes)

Say: *"Now the interesting one: what happens when one popular stock has a lot of
alerts?"*

```bash
docker compose exec engine node scripts/load-test-t2.js
```

One command: it creates 100,000 alerts on one symbol, pushes prices at that symbol, and
prints comparisons per second, engine lag, busy percentage and CPU. Expect the engine
pegged at 100% busy, around 400,000 comparisons per second, and a price waiting
seconds before it is even looked at.

Then open <http://localhost:8000/benchmark>: the run has already recorded itself.

```bash
docker compose exec engine node scripts/load-test-t2.js --cleanup
```

On the `phase-3-fixed` branch the same command prints about 8 ms of lag and no
comparisons, because a Sorted Set answers "which alerts has this price crossed?"
directly. See Act 5.

Screenshot: the T2 result block, then the benchmark page with the before number on it
(after Act 5 the same page holds both).

## Act 5 - the three fixes (about 6 minutes)

Switch to the fixed branch and bring the stack back up:

```bash
git checkout phase-3-fixed
docker compose down -v && docker compose up -d --build
```

Say: *"Same three demos. Watch what changes."*

**T1.** Stop Redis, create an alert, and show the 201 instead of the 500:

```bash
docker compose stop redis
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
docker compose exec postgres psql -U stock -d stock_alerts -c "select alert_id, attempts, processed_at from outbox"
docker compose start redis
docker compose logs -f outbox
```

The alert was safe the whole time and reaches the cache when Redis is back. One alert
for one request, and the client was never told to retry.

**T3.** Create an alert, let it fire, replay the trigger ten times:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
```

`0 new` notifications, where the naive branch produced ten.

**T2.** The same load test as Act 4, then the benchmark page:

```bash
docker compose exec engine node scripts/load-test-t2.js
docker compose exec engine node scripts/load-test-t2.js --cleanup
```

Open <http://localhost:8000/benchmark>: the before and after numbers sit side by side,
with the percentage change. That page is the deliverable of the whole exercise.

Screenshot: the 201 with Redis stopped, the `0 new` line, and the benchmark page with
both columns.

## Reset between runs

```bash
docker compose down -v && docker compose up -d --build
```

`-v` also drops the database volume, so counters and alert ids start from zero again.
Without `-v` the alerts stay, which is usually what you want mid-demo.

## Screenshot checklist

| Shot | When | What it proves |
| --- | --- | --- |
| Dashboard with a fresh notification | Act 1 | the whole path works, with the latency |
| Red Redis pill, counters `n/a` | Act 2 | the system survives losing Redis |
| `HTTP 500` plus `alerts in Postgres: 2` | Act 2 | the duplicate, the T1 bug |
| `1 before, 11 after` | Act 3 | duplicate notifications, the T3 bug |
| Benchmark page, naive vs fixed | Act 4 / Act 5 | the numbers that justify each fix |
| `HTTP 201` with Redis stopped, `delivered 1 rows` after | Act 5 | the T1 fix |
| `1 before, 1 after (0 new)` | Act 5 | the T3 fix |

## Plain-language notes

Short glosses for anything that sounds like jargon, useful if the client asks:

* **Postgres** is the database: slow-ish, permanent, the copy you trust after a crash.
* **Redis** is an in-memory store: very fast, holds what the matcher needs right now.
* **Stream** is a Redis list you can read in order, with a bookmark per reader, so two
  readers never handle the same price twice.
* **Hash** is a Redis dictionary. One per symbol here, so reading it means reading
  every alert of that symbol. That is the slow part T2 exposes.
* **Sorted Set** is a Redis dictionary ordered by a number. Scored on the target price,
  it answers "which alerts are below 190?" without reading the rest.
* **Consumer group** is how Redis shares a stream between several readers, and
  remembers what each one has already handled.
* **Warm-up** is loading the active alerts from Postgres into Redis when the engine
  starts, so a restart does not lose them.
