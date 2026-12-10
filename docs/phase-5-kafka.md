# Phase 5 - Kafka (branch `phase-5-kafka`)

This is the bonus phase. Nothing in phases 1-4 changes: the same dashboard, the same
three fixes, the same benchmark and latency pages. What changes is the plumbing between
the pieces.

Run it:

```bash
git checkout phase-5-kafka
docker compose up -d --build
# open http://localhost:8000
```

## What the branch adds

**Prices arrive on a topic instead of a stream.** `prices` has 12 partitions and every
message is keyed by symbol, so all prices for one symbol land in the same partition in
order. The simulator produces to it; the engine consumes it.

**The engine is a consumer group.** `engine` and `engine-2` run the same image in the
group `engine`. Kafka gives each instance half the partitions. Stop one and the other
takes over its partitions within a few seconds, without a restart.

**Matching and notification are separate services.** The engine publishes to
`alerts.triggered` (keyed by symbol). A `notifier` container consumes that topic and
writes the notification row. The engine no longer writes notifications, so the two can
be deployed, restarted and scaled apart.

**The outbox publishes to Kafka.** Every alert still writes its row and an outbox row in
one transaction. `outbox-publisher` claims unpublished rows
(`select ... for update skip locked`), publishes them to `alerts.created`, and marks
them `published_at`. `cache-writer` consumes that topic, writes the Redis Sorted Set,
then marks the row `processed_at`. One durable path: the topic is fed from the outbox,
and the cache is fed from the topic.

**A dead letter topic.** A message that fails three times goes to `alerts.dlq` with its
source topic, partition, offset, key and the raw payload, plus the error. It does not
block the partition behind it.

**Consumer lag on the dashboard.** The engine writes lag for all three groups into the
same Redis hash the dashboard already reads, so the two metric rows at the bottom show
`prices partitions` and `kafka lag: engine / notifier / cache` instead of stream length
and queue age.

## The topics

| Topic | Partitions | Key | Who writes | Who reads |
| --- | --- | --- | --- | --- |
| `prices` | 12 | symbol | `simulator` | `engine`, `engine-2` (group `engine`) |
| `alerts.triggered` | 12 | symbol | `engine` | `notifier` (group `notifier`) |
| `alerts.created` | 12 | symbol | `outbox-publisher` | `cache-writer` (group `cache-writer`) |
| `alerts.dlq` | 1 | original key | `notifier`, `cache-writer` | a person, when something fails |

Topics are created on startup by whichever service starts first, so there is no manual
setup step.

## The acceptance test: kill an engine while prices flow

```bash
docker compose exec engine node scripts/kill-engine.js
```

It prints the current partition assignment for the group. Then, in a second terminal in
the project folder:

```bash
docker compose stop engine
```

The script waits for the rebalance, prints the new assignment, and shows the surviving
instance now reading all 12 partitions. Then:

```bash
docker compose exec engine node scripts/kill-engine.js verify
```

That counts what actually happened: triggered alerts, notifications, any alert with two
notifications, and any triggered alert with none. On a clean run it prints
`PASS: every triggered alert was delivered exactly once.`

To put the second engine back: `docker compose start engine`.

`node scripts/kill-engine.js status` just prints the assignment, which is handy if you
want to narrate without the wait.

## Why nothing is lost and nothing is sent twice

The engine commits its offset only after a price has been handled, so a killed instance
loses nothing it had acknowledged and replays what it had not. On the notification side,
the claim is a conditional update (`where id = $1 and status = 'active'`), so a replayed
message finds the alert already triggered, changes no rows, and writes no second
notification. Delivery is at least once; the write is idempotent.

## Why the dashboard shows the total, not one engine

With two engine instances each one consumes about half the partitions, so each one sees
about half the prices: roughly 1,000/s each on a 2,000/s feed. Every instance writes its
own `engine:stats:<consumer>` hash, and the API adds those up before drawing the
dashboard, so the number on screen is the whole system. The row also says how many
engines are behind it, e.g. "2,000 (2 engines)". If you see roughly half the simulator's
rate on an older build, that is this: one worker's share, not a slow pipeline.

## What "engine busy" means

It is the share of one instance's handler capacity in use, so it means the same thing
whether the instance runs one partition or six. Every price handler times itself, the
times are added up over the second, and the total is divided by the number of prices the
instance can handle at once (`KAFKA_CONSUMED_CONCURRENTLY`). On the Redis-stream branches
that number is 1, so busy there is unchanged.

Two things follow, and both are on the dashboard so a reviewer does not have to ask:

- `engine busy` is the average across instances, because it is a share of each second.
- `cpu` is the total for all engines, because it is the system's cost. Two engines at 7%
  each show `cpu 14% of a core, all engines`.

`COMPARISONS / SEC` at 0 with prices flowing is healthy: it counts candidates the cache
returned, and with no alerts cached for those symbols there is nothing to compare. The
dashboard says so on the line rather than leaving a bare 0 next to a busy percentage.

## What the dashboard reads on a healthy run

Measured with the simulator at 2,000 prices/sec and two engines:

| Line | Reading |
| --- | --- |
| prices/sec | 1,999 to 2,001 (the sum across both engines, and it says "2 engines") |
| engine busy | 11-12% |
| cpu | 12-17% of a core, all engines |
| kafka lag | engine 0 / notifier 0 / cache 0 |
| group partitions | 12 |
| price age (`lag_ms`) | 23-33 ms |

A price crossing an alert in that state produced a notification 40 ms later, and
`node scripts/kill-engine.js verify --since-minutes 10` reported one triggered alert, one
notification, no duplicates and none missing.

## Partitions per instance

`KAFKA_CONSUMED_CONCURRENTLY` (default 6) is how many partitions one instance handles at
the same time. Messages inside a partition are still processed in order, which is what
keying by symbol guarantees; the setting only stops an instance that owns several
partitions from draining them one after another. The same setting is used by the
notification service and the cache writer.

## The earlier scripts still work

`scripts/load-test-t2.js`, `scripts/latency-run.js` and `scripts/replay-trigger.js` all
publish through `scripts/lib/publish.js`, which picks the transport from `BROKER`. On
this branch that means they push to the `prices` and `alerts.triggered` topics instead of
the Redis streams, so the same commands from phases 2 to 4 produce the same results here
without edits.

## Consumer lag

```bash
docker compose exec engine node scripts/kafka-lag.js
```

Prints total lag per group and per partition. This is the number to watch during a load
test: if `engine` lag climbs while prices keep arriving, the engine is behind. The same
computation feeds the dashboard.

## Verified against a real broker

Before delivery this branch was run against a single-node Kafka 3.7.0 broker (KRaft) on
a laptop, with Postgres and Redis alongside it, using the code in this repo. What was
observed, in order:

- Topics created on startup with 12 / 12 / 12 / 1 partitions.
- A price of 101 on `KAFKATEST` reached the engine on the `prices` topic, matched alert
  401, and the notifier wrote the notification 110 ms later, having consumed
  `alerts.triggered`.
- The outbox publisher moved 401 pending rows to `alerts.created`; the cache writer
  marked them processed and the alert appeared in the Redis Sorted Set.
- Two engine instances in group `engine` split the 12 partitions 6 and 6, covering all
  twelve, and killing one put the group into rebalance.
- Consumer lag read 0 per group on the one topic each group actually reads.
- Two instances at the simulator's 2,000/s: the dashboard read 1,999-2,001/s in total,
  busy 11-12%, cpu 12-17% of a core across both, lag 0/0/0, 12 group partitions.
- The delivered-exactly-once check counted 201 triggered alerts against 201
  notifications: no duplicates, none missing.

## What is different from the brief

- The brief says a separate notification service consuming `alerts.triggered`. Done, and
  the engine no longer writes notifications at all on this branch.
- The brief says outbox to Kafka. Done as `outbox-publisher` → `alerts.created` →
  `cache-writer`. `published_at` and `processed_at` are tracked separately, because the
  API can still write the cache inline and the alert must reach the topic anyway.
- The brief says a dead letter topic. Done, one partition, original coordinates kept.
- The brief says the prices topic is keyed by symbol with about 12 partitions. 12, keyed
  by symbol.
- Single-node Kafka in KRaft mode, no ZooKeeper, replication factor 1. That is a laptop
  choice, not a design claim: the compose file is the only place that would change for a
  real cluster.
- The php `outbox` worker from phase 3 is not started on this branch, because
  `outbox-publisher` plus `cache-writer` replace it. It is still in the code and still
  runs on the phase-3 branch.

## Tests that run without Docker

```bash
cd engine && node --test test/*.test.js
```

Covers the message shapes that cross a topic boundary (trigger payload, dead letter
envelope, cache entry) plus the existing matcher, cache and notifier tests. The PHP side
has `tests/Feature/OutboxPublishTest.php`, which checks that a new alert leaves an
unpublished outbox row and that publishing does not mark it processed.

## If something looks wrong

**The engine log says it is waiting for the broker.** Kafka takes 10-20 seconds to
accept connections on a cold start. `docker compose logs -f kafka` shows the broker
coming up; the engine retries.

**Lag keeps climbing.** Check `docker compose ps` for a dead engine, then
`docker compose logs engine`. A growing lag with a healthy engine usually means the load
is outrunning one instance, which is the case the second instance exists for.

**Nothing on `alerts.triggered`.** Confirm the engine is in Kafka mode: the dashboard's
stream row reads `prices partitions: 12` when it is. If it reads `stream length`, the
container is running an older image; rebuild with `docker compose up -d --build`.
