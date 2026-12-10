# Phase 1 - the baseline (branch `main`, tag `phase-1-naive`)

**Say this.** "A user says notify me when Apple reaches 190 dollars. The API stores that
in Postgres. The matching engine keeps every active alert in Redis, reads about two
thousand prices a second from a stream, and compares. When a price crosses, it writes a
notification and the dashboard shows it within a second."

**Show this.**

```bash
docker compose up -d --build
```

Open <http://localhost:8000>, wait for prices/sec to settle around 2,000, then click
**Trigger a demo alert**. A notification appears in the feed with its latency.

**The one number.** "Two thousand prices a second, five thousand symbols, and the
engine keeps up: lag stays in the low tens of milliseconds."

**If they ask why Redis at all.** "Postgres is the truth, Redis is the speed. Checking
five million alerts in Postgres for every price would be too slow; the engine needs the
alerts in a shape it can read in microseconds."
