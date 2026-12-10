# Phase 5 - Kafka (branch `phase-5-kafka`)

**Say this.** "Everything up to here runs on Redis Streams, which is one machine's
worth of queue. Phase 5 swaps that for Kafka without touching the rest of the system,
because only one file knew how prices arrived."

**Show this.**

```bash
docker compose up -d --build
docker compose exec engine node scripts/kafka-lag.js
```

The first line starts Kafka alongside everything else. The second prints how many
messages are waiting for each consumer group, per partition. On a healthy run the
numbers are near zero and stay there.

**The one idea.** "A topic with twelve partitions is twelve queues in a row. Prices are
keyed by symbol, so every AAPL price lands in the same partition and arrives in order.
Two engines in one consumer group split those partitions between them, and if one dies
the other picks up the orphaned ones."

**Show the failover.**

```bash
docker compose exec engine node scripts/kill-engine.js
```

It prints which engine owns which partitions, then tells you the one command to run in
a second window (`docker compose stop engine`). It waits for the rebalance, prints the
new assignment, and then you run:

```bash
docker compose exec engine node scripts/kill-engine.js verify
```

**The answer to "did we lose anything".** "Every triggered alert has exactly one
notification. Nothing lost, nothing sent twice, while one of the two engines was being
killed."

**If they ask what is different from the Redis version.** "Three things. Prices go
through Kafka instead of a Redis Stream. Matching and notification are two separate
services talking over a topic, so the notifier can be restarted or scaled on its own.
And the outbox now publishes to Kafka, so the cache is fed from the topic instead of a
worker reaching into Postgres."

**If they ask what happens to a message that keeps failing.** "After three tries it
goes to a dead letter topic with its original topic, partition and offset, so it can be
replayed later instead of blocking everything behind it."
