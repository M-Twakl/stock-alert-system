'use strict';

/**
 * Publishes one Redis Hash that the dashboard reads, so the demo can show
 * prices/sec, comparisons/sec, engine busy % and the queue lag that T2 blows up.
 */
class EngineStats {
  constructor({ redis, implementation, consumer, intervalMs, slots }) {
    this.redis = redis;
    this.implementation = implementation;
    this.consumer = consumer;
    this.intervalMs = intervalMs;
    // How many prices this instance can handle at the same time. Busy is the
    // share of that capacity in use, so it means the same thing whether the
    // instance runs one partition or six.
    this.slots = Math.max(1, slots || 1);
    this.startedAt = Date.now();

    this.window = this.emptyWindow();
    this.pricesPerSec = 0;
    this.comparisonsPerSec = 0;
    this.busyPct = 0;
    this.lagMs = 0;
    this.publishedPerSec = 0;
    this.cpuPct = 0;
    this.lastCpu = process.cpuUsage();

    this.timer = null;
  }

  emptyWindow() {
    return { start: Date.now(), prices: 0, comparisons: 0, published: 0, busyMs: 0 };
  }

  countPrice() {
    this.window.prices += 1;
  }

  countPublished(n) {
    this.window.published += n;
  }

  addBusy(ms) {
    this.window.busyMs += ms;
  }

  observeLag(priceTs) {
    if (!priceTs) return;
    this.lagMs = Math.max(0, Date.now() - priceTs);
  }

  get comparisons() {
    return this.window.comparisons;
  }

  set comparisons(value) {
    this.window.comparisons = value;
  }

  start() {
    this.timer = setInterval(() => this.flush(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async flush() {
    const window = this.window;
    const now = Date.now();
    const elapsedMs = Math.max(1, now - window.start);

    this.pricesPerSec = Math.round((window.prices * 1000) / elapsedMs);
    this.comparisonsPerSec = Math.round((window.comparisons * 1000) / elapsedMs);
    this.publishedPerSec = Math.round((window.published * 1000) / elapsedMs);
    this.busyPct = Math.min(100, Math.round((window.busyMs / (elapsedMs * this.slots)) * 100));

    // CPU this process actually burned, as a share of one core.
    const usage = process.cpuUsage(this.lastCpu);
    this.lastCpu = process.cpuUsage();
    this.cpuPct = Math.min(100, Math.round(((usage.user + usage.system) / 1000 / elapsedMs) * 100));

    this.window = this.emptyWindow();

    const payload = {
      implementation: this.implementation,
      consumer: this.consumer,
      prices_per_sec: this.pricesPerSec,
      comparisons_per_sec: this.comparisonsPerSec,
      triggers_per_sec: this.publishedPerSec,
      lag_ms: this.lagMs,
      busy_pct: this.busyPct,
      cpu_pct: this.cpuPct,
      updated_at_ms: now,
      started_at_ms: this.startedAt,
    };

    try {
      // One hash for this instance, so the dashboard can add up several engines,
      // and the old single hash for anything that still reads only that. With two
      // engines each sees about half the prices, and the single hash is whichever
      // wrote last, which reads as "half the throughput" when nothing is wrong.
      await this.redis.hset('engine:instances', this.consumer, JSON.stringify(payload));
      await this.redis.hset('engine:stats', payload);
    } catch (err) {
      // Redis being down is a supported state during the T1 demo.
    }
  }
}

module.exports = { EngineStats };
