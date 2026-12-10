# Phase 2 - break it on purpose (branch `phase-2-broken`)

**Say this.** "Before fixing anything I wanted the failures on camera. Three of them, and
each one is a design decision that looks fine until it is under load."

**Show this, in order.**

```bash
docker compose stop redis
docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
# HTTP 500, and the alert is in Postgres anyway. Run it again: two alerts.
docker compose start redis
```

"One user, one intent, two alerts. The API saved to Postgres, then tried Redis, and told
the client it failed after the important part had already succeeded."

```bash
docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
# 1 before, 11 after (10 new)
```

"Delivery is at least once, so the same event can arrive twice. Nothing stopped it."

```bash
docker compose exec engine node scripts/load-test-t2.js
# 448,000 comparisons per second, 100% busy, prices waiting up to 3.9 seconds
```

"One popular symbol with a hundred thousand alerts. Every price reads every alert of
that symbol. The engine is pegged and the alerts are late."

**The one number.** "448,430 comparisons per second to deliver zero alerts, and a price
waiting 3.9 seconds before anyone looked at it."

**If they ask what I would fix first.** "The duplicate notifications, because they are
what a user notices, then the scan, because it is what makes the whole thing fall over."
