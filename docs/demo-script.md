# Demo script

A walkthrough for showing the system to a client from your laptop, in the order that
tells the story best. Every command below works on Windows PowerShell, macOS and
Linux: the scripts run inside the engine container, so nothing has to be installed on
the host.

Acts 1 to 4 work on `phase-2-broken` (they show the failures) and on `phase-3-fixed`
(they show the fix). Act 5 is the payoff: the same commands on the fixed branch, next
to the before numbers on the benchmark page.

## Before the demo

Start from a clean slate, even if the stack is already running:

```bash
docker compose down -v && docker compose up -d --build
docker compose ps            # postgres, redis, api, outbox, engine, simulator all Up
```

`-v` throws away the volumes, which is what you want before the first act: without it the
stream data and the database rows from an earlier run are still there, and the baseline
looks broken on the dashboard (a stream 200,000 long, lag near 100 seconds, notifications
a minute old), none of it from the code you are about to show.

Use `-v` once, here at the start, and not again during the demo. The recorded benchmark
runs live in Postgres, so `-v` deletes them, and the before column is what the fixed run is
compared against. When you switch branches later, a plain `docker compose down` is enough:
Redis has no volume, so the stream and the cache start empty anyway while Postgres keeps
the recorded runs. The demo script on `phase-3-fixed` shows that switch.

Open <http://localhost:8000> and leave it on the big screen. Wait until `Prices / sec`
shows about 2,000 and `Engine lag` is small. That is the stack warmed up.

Keep a second terminal open for commands, and a third tab on
<http://localhost:8000/benchmark>.

## Short commands

`demo.ps1` at the repo root wraps the long commands. Every subcommand prints what it is
about to do and what it found, so you can read it out loud while it runs.

```powershell
.\demo.ps1 status                 # branch, what is running, prices/sec and lag
.\demo.ps1 up                     # start the stack (keeps the data)
.\demo.ps1 down                   # stop it (keeps the data and the benchmark rows)
.\demo.ps1 reset                  # full wipe, deletes the recorded benchmark runs too
.\demo.ps1 redis stop             # stop Redis (Act 2 and Act 5)
.\demo.ps1 redis start            # start it again
.\demo.ps1 redis status
.\demo.ps1 alert AAPL 190 above   # create an alert; the symbol defaults to AAPL
.\demo.ps1 replay 10              # replay the newest AAPL trigger ten times
.\demo.ps1 load                   # the T2 load test
.\demo.ps1 load-clean             # remove the load-test alerts
.\demo.ps1 naive                  # switch to phase-2-broken, benchmark rows kept
.\demo.ps1 fixed                  # switch to phase-3-fixed, benchmark rows kept
.\demo.ps1 verify                 # every alert that fired produced exactly one notification
.\demo.ps1 outbox                 # the outbox rows, to show a delivery still waiting
```

If PowerShell refuses to run the file, allow local scripts for this window:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

Each act below shows the short command first, then the raw `docker compose` command
underneath, so anyone can see what the script does.

## Act 1 - one alert, end to end (about 2 minutes)

Say: *"A user asks to be told when AAPL goes above 190. Watch how long it takes."*

Click **Trigger a demo alert**. A line appears in **Live notifications** within a
second or two, with the latency on the right (a few tens of milliseconds). From the
terminal the same thing is `.\demo.ps1 alert AAPL 190 above`.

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

```powershell
.\demo.ps1 redis stop
```

Under the hood:

```bash
docker compose stop redis
```

The **Redis** pill turns red and the cache counters show `n/a`. The dashboard keeps
working: it is designed to survive exactly this.

Now create an alert:

```powershell
.\demo.ps1 alert AAPL 190 above
```

Under the hood:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
```

It prints `HTTP 500`. Then it prints what is in Postgres: **the alert is there
anyway**. The caller was told the request failed, so the caller retries:

```powershell
.\demo.ps1 alert AAPL 190 above
```

Under the hood:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
```

Two rows now. One user request, two alerts, and a notification for each once Redis
comes back.

```powershell
.\demo.ps1 redis start
```

Under the hood:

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

Replay the trigger on the alert that just fired:

```powershell
.\demo.ps1 replay 10
```

Under the hood:

```bash
docker compose exec engine node scripts/replay-trigger.js --symbol AAPL --latest --times 10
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

```powershell
.\demo.ps1 load
```

Under the hood:

```bash
docker compose exec engine node scripts/load-test-t2.js
```

One command: it creates 100,000 alerts on one symbol, pushes prices at that symbol, and
prints comparisons per second, engine lag, busy percentage and CPU. Expect the engine
pegged at 100% busy, around 400,000 comparisons per second, and a price waiting
seconds before it is even looked at.

Then open <http://localhost:8000/benchmark>: the run has already recorded itself.

```powershell
.\demo.ps1 load-clean
```

Under the hood:

```bash
docker compose exec engine node scripts/load-test-t2.js --cleanup
```

On the `phase-3-fixed` branch the same command prints about 8 ms of lag and no
comparisons, because a Sorted Set answers "which alerts has this price crossed?"
directly. See Act 5.

Screenshot: the T2 result block, then the benchmark page with the before number on it
(after Act 5 the same page holds both).

Leave the stack alone between here and the switch to the fixed branch, and do not use `-v`
from now on: the naive run you just recorded lives in Postgres, and the fixed run needs it
on the page.

## Act 5 - the three fixes (about 6 minutes)

Make sure you are on the fixed branch, then bring the stack back up. The `git checkout`
does nothing if you are already there:

```powershell
.\demo.ps1 fixed
```

Under the hood:

```bash
git checkout phase-3-fixed
docker compose down && docker compose up -d --build
```

No `-v` on this one. Postgres keeps the benchmark runs from Act 4, so the page can hold
both columns, and Redis starts empty anyway because it has no volume. `-v` here would
delete the before numbers you are about to compare against.

Say: *"Same three demos. Watch what changes."*

**T1.** Stop Redis, create an alert, and show the 201 instead of the 500:

```powershell
.\demo.ps1 redis stop
.\demo.ps1 alert AAPL 190 above
.\demo.ps1 outbox                 # the alert is waiting there, not in the cache yet
.\demo.ps1 redis start
docker compose logs -f outbox     # Ctrl-C once the delivered line appears
```

Under the hood:

```bash
docker compose stop redis
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
docker compose exec postgres psql -U stock -d stock_alerts -c "select alert_id, attempts, processed_at from outbox"
docker compose start redis
docker compose logs -f outbox     # Ctrl-C once the delivered line appears
```

The alert was safe the whole time and reaches the cache when Redis is back. One alert
for one request, and the client was never told to retry.

**T3.** Create an alert, let it fire, then replay the trigger ten times. `--latest`
picks the newest AAPL alert, the one you just created, so you never have to copy an id:

```powershell
.\demo.ps1 alert AAPL 190 above
.\demo.ps1 replay 10
```

Under the hood:

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
docker compose exec engine node scripts/replay-trigger.js --symbol AAPL --latest --times 10
```

`0 new` notifications, where the naive branch produced ten.

**T2.** The same load test as Act 4, then the benchmark page:

```powershell
.\demo.ps1 load
.\demo.ps1 load-clean
```

Under the hood:

```bash
docker compose exec engine node scripts/load-test-t2.js
docker compose exec engine node scripts/load-test-t2.js --cleanup
```

Open <http://localhost:8000/benchmark>: the before and after numbers sit side by side,
with the percentage change. That page is the deliverable of the whole exercise.

Screenshot: the 201 with Redis stopped, the `0 new` line, and the benchmark page with
both columns.

## Reset between runs

```powershell
.\demo.ps1 reset
```

Under the hood:

```bash
docker compose down -v && docker compose up -d --build
```

This is the full reset, for when the demo is over and you want to start from nothing.
`-v` drops the database volume, so counters and alert ids start from zero, and it also
deletes the recorded benchmark runs, which is the point of a full reset.

Mid-demo, when you are only switching branches, use a plain `docker compose down` instead:
the alerts stay, the benchmark rows stay, and Redis empties itself.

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
