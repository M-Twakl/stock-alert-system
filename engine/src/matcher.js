'use strict';

const DIRECTIONS = ['above', 'below'];

function parsePriceMessage(id, fields) {
  // XADD writes a flat field/value list: [symbol, AAPL, price, 190.12, ts, 1700000000000]
  const map = {};
  for (let i = 0; i < fields.length; i += 2) {
    map[fields[i]] = fields[i + 1];
  }

  const price = Number(map.price);
  const ts = Number(map.ts);

  return {
    id,
    symbol: map.symbol,
    price: Number.isFinite(price) ? price : null,
    ts: Number.isFinite(ts) ? ts : null,
  };
}

/**
 * R4: compare one price against the alerts of that symbol and publish a
 * trigger event for every alert it crosses.
 */
async function matchPrice(price, { cache, broker, stats }) {
  if (price.symbol === undefined || price.price === null) return 0;

  let published = 0;

  for (const direction of DIRECTIONS) {
    const { matches, comparisons } = await cache.findMatches(price.symbol, direction, price.price);
    stats.comparisons += comparisons;

    for (const alert of matches) {
      // Take the alert out of the cache first so the next price of the same
      // batch cannot match it twice.
      await cache.remove(price.symbol, direction, alert.id);

      await broker.publishTrigger({
        alertId: alert.id,
        userId: alert.user_id,
        symbol: alert.symbol,
        direction,
        targetPrice: alert.target_price,
        price: price.price,
        ts: price.ts ?? Date.now(),
      });

      published += 1;
    }
  }

  return published;
}

module.exports = { matchPrice, parsePriceMessage, DIRECTIONS };
