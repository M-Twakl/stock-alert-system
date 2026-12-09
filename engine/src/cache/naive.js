'use strict';

/**
 * Phase 1 cache shape: one Redis Hash per (symbol, direction) holding every
 * active alert for that key, field = alert id, value = the alert as JSON.
 *
 * findMatches() therefore reads the whole Hash and compares the price against
 * every member. That is the cost T2 measures.
 */
class NaiveHashCache {
  constructor(redis) {
    this.redis = redis;
  }

  static key(symbol, direction) {
    return `alerts:${symbol}:${direction}`;
  }

  async warmUp(alerts) {
    const chunkSize = 500;
    let written = 0;

    for (let i = 0; i < alerts.length; i += chunkSize) {
      const pipeline = this.redis.pipeline();
      for (const alert of alerts.slice(i, i + chunkSize)) {
        pipeline.hset(
          NaiveHashCache.key(alert.symbol, alert.direction),
          String(alert.id),
          JSON.stringify({
            id: alert.id,
            user_id: alert.user_id,
            symbol: alert.symbol,
            target_price: Number(alert.target_price),
            direction: alert.direction,
          })
        );
        written += 1;
      }
      await pipeline.exec();
    }

    return written;
  }

  /**
   * Returns the alerts this price crosses. `comparisons` is how many alerts had
   * to be read and compared, which is the number the benchmark reports.
   */
  async findMatches(symbol, direction, price) {
    const raw = await this.redis.hgetall(NaiveHashCache.key(symbol, direction));
    if (!raw) return { matches: [], comparisons: 0 };

    const entries = Object.values(raw);
    const matches = [];

    for (const value of entries) {
      let alert;
      try {
        alert = JSON.parse(value);
      } catch {
        continue; // a corrupt member should not take the engine down
      }

      const hit = direction === 'above'
        ? price >= alert.target_price
        : price <= alert.target_price;

      if (hit) matches.push(alert);
    }

    return { matches, comparisons: entries.length };
  }

  async remove(symbol, direction, alertId) {
    await this.redis.hdel(NaiveHashCache.key(symbol, direction), String(alertId));
  }
}

module.exports = { NaiveHashCache };
