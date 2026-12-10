'use strict';

/**
 * Phase 3 (T2 fix) cache shape.
 *
 * One Redis Sorted Set per symbol and direction, scored on the alert's target
 * price, plus a Hash holding the alert details:
 *
 *   alerts:AAPL:above   zset  member = alert id, score = target price
 *   alerts:AAPL:below   zset
 *   alerts:AAPL:data    hash  field = alert id, value = the alert as JSON
 *
 * To match a price the engine asks Redis "which alerts has this price already
 * reached?" and gets back only those members:
 *
 *   above: ZRANGEBYSCORE alerts:AAPL:above -inf <price>
 *   below: ZRANGEBYSCORE alerts:AAPL:below <price> +inf
 *
 * Redis walks a tree instead of the engine walking every alert, so the cost
 * stops depending on how many alerts the symbol has. That is the whole T2 fix.
 *
 * Members are alert ids, not JSON blobs, so the API and the engine cannot
 * disagree about float formatting and end up with two members for one alert.
 */
class SortedSetCache {
  /** How many matches one price may pull out of the set at once. */
  static MATCH_LIMIT = 200;

  constructor(redis) {
    this.redis = redis;
  }

  static key(symbol, direction) {
    return `alerts:${symbol}:${direction}`;
  }

  static dataKey(symbol) {
    return `alerts:${symbol}:data`;
  }

  async warmUp(alerts) {
    const chunkSize = 500;
    let written = 0;

    for (let i = 0; i < alerts.length; i += chunkSize) {
      const pipeline = this.redis.pipeline();

      for (const alert of alerts.slice(i, i + chunkSize)) {
        pipeline.zadd(
          SortedSetCache.key(alert.symbol, alert.direction),
          String(Number(alert.target_price)),
          String(alert.id)
        );
        pipeline.hset(
          SortedSetCache.dataKey(alert.symbol),
          String(alert.id),
          JSON.stringify({
            id: Number(alert.id),
            user_id: Number(alert.user_id),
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
   * The alerts this price has reached.
   *
   * `comparisons` is how many candidates Redis handed back, which is what the
   * benchmark reports: the naive cache returned every alert of the symbol, this
   * one returns only the ones that can actually fire.
   */
  async findMatches(symbol, direction, price) {
    const key = SortedSetCache.key(symbol, direction);
    const [min, max] = direction === 'above'
      ? ['-inf', String(price)]
      : [String(price), '+inf'];

    const ids = await this.redis.zrangebyscore(key, min, max, 'LIMIT', 0, SortedSetCache.MATCH_LIMIT);
    if (!ids || ids.length === 0) {
      return { matches: [], comparisons: 0 };
    }

    const raw = await this.redis.hmget(SortedSetCache.dataKey(symbol), ...ids);
    const matches = [];

    for (const value of raw || []) {
      if (!value) continue;
      try {
        matches.push(JSON.parse(value));
      } catch {
        // A corrupt detail row must not take the engine down.
      }
    }

    return { matches, comparisons: ids.length };
  }

  /** Take a triggered alert out of the set so it cannot fire twice. */
  async remove(symbol, direction, alert) {
    const id = typeof alert === 'object' ? alert.id : alert;
    const pipeline = this.redis.pipeline();
    pipeline.zrem(SortedSetCache.key(symbol, direction), String(id));
    pipeline.hdel(SortedSetCache.dataKey(symbol), String(id));
    await pipeline.exec();
  }
}

module.exports = { SortedSetCache };
