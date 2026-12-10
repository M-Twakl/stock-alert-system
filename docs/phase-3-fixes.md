# Phase 3: the three fixes

This branch is `phase-2-broken` plus three changes. The commands that reproduced the
failures still work here, and now they show the fix instead of the failure.

| Failure | Phase 2 (naive) | This branch (fixed) |
| --- | --- | --- |
| T1 Redis goes down | Postgres write, then Redis write. Redis down means HTTP 500 with the alert already saved, so the client retries and the alert exists twice | The alert and an outbox row are saved in one transaction. The API answers 201 every time. A worker moves the row into Redis when Redis is back |
| T2 one symbol with 100,000 alerts | One Hash per symbol. Every price reads the whole Hash and compares against every alert | One Sorted Set per symbol, ordered by target price. The engine asks Redis for the alerts this price has reached, and removes the ones that fire |
| T3 the same trigger twice | The status update has no guard, so every replay writes another notification | `update ... where id = ? and status = 'active'`, and the notification is written only when exactly one row changed |

Everything below is a `docker compose` command, so it runs the same on Windows,
macOS and Linux.

---

## T1: Redis goes down while an alert is being created

```bash
docker compose stop redis
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 191 --direction above
```

**What you should see** is a 201, not an error:

```
request 1/1: HTTP 201 - alert #1 created

alerts for AAPL above 191 in Postgres: 1
  #1  AAPL  above  191  active
```

Run the same command a second time. You get a second alert, and that is correct: two
separate requests are two separate intents. What is gone is the *reason* to retry.
In phase 2 the first request answered 500, so a real client would send the second
request itself, without the user asking twice.

Behind that, the alert is waiting to reach Redis:

```bash
docker compose exec postgres psql -U stock -d stock_alerts -c "select alert_id, attempts, processed_at, left(last_error, 40) from outbox"
```

```
 alert_id | attempts | processed_at |    left
----------+----------+--------------+-------------
        1 |        1 |              | Connection refused
```

Now start Redis again:

```bash
docker compose start redis
docker compose logs -f outbox
```

```
delivered 1 rows (total 1, pending 0)
```

The alert is in the cache, once. The dashboard shows `Alerts in Redis cache: 1`.

**Why this works.** The alert and a row in the `outbox` table are written by the same
Postgres transaction, so the database cannot end up with one and not the other. The
outbox row means "this alert still has to reach Redis". A separate process
(`php artisan outbox:work`, its own container) reads those rows, writes them to Redis,
and marks them done. If Redis is down it keeps retrying, and the alert reaches Redis
the moment Redis is back.

*Gloss:* an outbox is a to-do table. You write your real change and the to-do row in
one transaction, then a worker works through the to-dos. It exists because Postgres
and Redis cannot join one transaction.

**Screenshot:** the 201, the `Connection refused` row in `outbox`, then the
`delivered 1 rows` line after `docker compose start redis`.

---

## T2: one popular symbol with 100,000 alerts

Same command as phase 2, unchanged:

```bash
docker compose exec engine node scripts/load-test-t2.js
```

**What you should see** (measured on this machine, one run):

```
---------------- T2 result ----------------
alerts on LOADTEST          100,000
prices pushed              100 (5/s)
engine throughput          2,006 prices/s (all symbols)
comparisons per second     0 median, 0 peak
engine lag                 7 ms median, 8 ms peak
engine busy                37% of the time
engine cpu                 11% of one core
lag 10s after the run      8 ms
-------------------------------------------
The engine kept up with this symbol.
```

Compare it with the same command on `phase-2-broken`:

| | naive | fixed |
| --- | --- | --- |
| comparisons per second (peak) | 448,430 | 0 |
| engine lag (median) | 2,061 ms | 7 ms |
| engine lag (peak) | 3,941 ms | 8 ms |
| engine busy | 100% | 37% |
| engine cpu | 83% of one core | 11% |

Both runs are on the benchmark page at <http://localhost:8000/benchmark>, side by side.

**Why this works.** Alerts for a symbol now live in a Sorted Set, which is a Redis
list kept in order by a number. That number is the target price. To match a price the
engine asks "which alerts are at or below this price?" (for an `above` alert) or "at
or above this price?" (for a `below` alert), and Redis walks its tree instead of the
engine walking 100,000 alerts. When an alert fires it is removed from the set.

*Gloss:* a Sorted Set is a list Redis keeps sorted for you, so "everything up to 190"
is one lookup instead of reading the whole list.

**Reading `comparisons per second: 0`.** On the naive branch that number counted every
alert the engine read. On this branch it counts the candidates Redis handed back, and
at a price of 100 with targets at 10,000 that is nothing. Zero is the honest answer:
the engine is no longer comparing anything it does not have to.

Remove the test data when you are done:

```bash
docker compose exec engine node scripts/load-test-t2.js --cleanup
```

**Screenshot:** the T2 result block, and the benchmark page with both columns.

---

## T3: the same trigger arrives twice

```bash
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
```

**What you should see:**

```
alert #1: AAPL above 190, notifications so far: 1
replaying the same trigger 10 times onto the "triggers" stream

notifications for alert #1: 1 before, 1 after (0 new)
```

Zero new notifications, where phase 2 produced ten. The engine log says why, once per
replay:

```
skipped trigger for alert 1: already_triggered
```

**Why this works.** Claiming an alert is now a conditional update:

```sql
update alerts set status = 'triggered', triggered_at = now()
 where id = $1 and status = 'active'
```

The first replay changes one row and writes the notification. Every replay after that
matches no rows, so nothing is written. The claim and the notification are in the same
transaction, so a crash between them cannot leave a notification for an alert that was
never claimed.

**Screenshot:** the `0 new` line and the `already_triggered` log lines.

---

## What differs from the brief's numbers

* The brief expects about **31 ms** of lag and **50%** busy after the fix. Measured
  here: **7-8 ms** and **37%**. Same shape, faster machine and a smaller price rate
  than the laptop the brief used.
* The brief's before numbers are about 336,000 comparisons per second and 18 s of
  delay. Measured here: 448,430 and 3.9 s. Same shape: the engine is pinned at 100%
  and the queue grows while prices keep arriving.
* Everything in the acceptance tests matches: 201 with Redis down, the alert appears
  in Redis when Redis comes back, no duplicates, and one notification for ten replays.

## Where the code is

| What | File |
| --- | --- |
| Outbox table | `api/database/migrations/2026_02_01_000001_create_outbox_table.php` |
| Alert + outbox in one transaction, then a cache attempt | `api/app/Services/AlertService.php` |
| The worker's query (`for update skip locked`) and delivery | `api/app/Services/AlertOutbox.php` |
| The worker itself | `api/app/Console/Commands/OutboxWork.php`, service `outbox` in `docker-compose.yml` |
| Sorted Set cache (API side) | `api/app/Support/PredisAlertCache.php` |
| Sorted Set cache (engine side) | `engine/src/cache/sorted.js` |
| Conditional claim + notification in one transaction | `engine/src/db.js` (`claimAndNotify`) |
| Before/after page | `api/app/Http/Controllers/Web/DashboardController.php`, `api/resources/views/benchmark.blade.php` |

## Things worth knowing

* There is one new container, `outbox`. It runs the same image as the API with a
  different command, and it does not run migrations (`RUN_MIGRATIONS=0`); the API
  container owns those.
* The outbox keeps one processed row per alert: 100,001 after a load test. Processed
  rows are inert and `docker compose down -v` clears them. Pruning old rows belongs in
  phase 4, next to the other housekeeping.
* `engine/scripts/load-test-t2.js` is byte for byte the file from phase 2. That is on
  purpose: the same command, the same flags, so the two runs compare like for like.
* The cache still lives only in Redis, which runs without persistence here. Restarting
  Redis empties it, and the engine re-warms it from Postgres and recreates its consumer
  groups. That behaviour is unchanged from phase 1.
* Drain the outbox by hand at any time with
  `docker compose exec api php artisan outbox:work --once`.
