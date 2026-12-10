# Phase 3 - the fixes (branch `phase-3-fixed`)

**Say this.** "Same three demos, same commands. Each fix is one idea."

**T1.** "Postgres and Redis cannot share a transaction, so I stopped asking them to. The
alert and a row in an outbox table are saved in one transaction. The API answers 201
straight away. A worker copies the outbox into Redis and keeps retrying until Redis
answers."

```bash
docker compose stop redis
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
# 201, alert created. The outbox row says "not in Redis yet".
docker compose start redis
docker compose logs -f outbox
# delivered 1 rows (total 1, pending 0)
```

**T3.** "Marking an alert as triggered is now a conditional update: only if it is still
active. A duplicate changes no rows and writes no notification."

```bash
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
# 1 before, 1 after (0 new)
```

**T2.** "Alerts now sit in a Redis Sorted Set ordered by target price, so the engine asks
which alerts this price has reached instead of reading all of them."

```bash
docker compose exec engine node scripts/load-test-t2.js
# 0 comparisons per second, 37% busy, 8 ms of lag
```

**The one number.** "Lag went from 3,941 milliseconds to 8."

**If they ask whether the demo is honest.** "One thing to be precise about: two identical
create requests still make two alerts, because that is two intents. What the fix removes
is the 500 that made the client send the second request."
