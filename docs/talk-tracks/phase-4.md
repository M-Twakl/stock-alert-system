# Phase 4 - measure it (branch `phase-4-measure`)

**Say this.** "The brief asks for an alert in under a second, ideally tens of
milliseconds. Every notification already stores its own latency, so I plotted them
instead of quoting an average."

**Show this.**

```bash
docker compose exec engine node scripts/latency-run.js
```

It creates two hundred alerts a cent apart, walks the price up through them, prints the
histogram, and records the percentiles. Then open <http://localhost:8000/latency> for
the bars, and <http://localhost:8000/benchmark> for before and after side by side.

**The one number.** "Half the alerts arrive in 1 millisecond, 99 out of 100 within 11
milliseconds, and every single one is under a second."

**If they ask why the median is so small.** "Because the engine is not doing any work it
does not need to. It asks Redis one question per price and gets back the one or two
alerts that qualify."

**If they ask about the slow tail.** "p99 is 11 milliseconds and the worst was 19. That
is Redis round trips and one Postgres insert, not queueing. If it grew, the thing to
watch is consumer lag, which is what phase 5 makes visible."
