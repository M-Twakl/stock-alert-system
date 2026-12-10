'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { SortedSetCache } = require('../src/cache/sorted');
const { fakeRedis, alert } = require('./helpers/fake-redis');

test('an "above" alert is found once the price reaches the target', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);
  await cache.warmUp([alert(1, 'AAPL', 190, 'above'), alert(2, 'AAPL', 200, 'above')]);

  const low = await cache.findMatches('AAPL', 'above', 189.99);
  assert.deepEqual(low.matches, []);
  assert.equal(low.comparisons, 0);

  const high = await cache.findMatches('AAPL', 'above', 190);
  assert.deepEqual(high.matches.map((m) => m.id), [1]);
  assert.equal(high.comparisons, 1);
});

test('a "below" alert is found once the price falls to the target', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);
  await cache.warmUp([alert(1, 'TSLA', 240, 'below'), alert(2, 'TSLA', 200, 'below')]);

  const at240 = await cache.findMatches('TSLA', 'below', 240);
  assert.deepEqual(at240.matches.map((m) => m.id), [1]);

  const at199 = await cache.findMatches('TSLA', 'below', 199);
  assert.deepEqual(at199.matches.map((m) => m.id).sort(), [1, 2]);
});

test('T2: a price costs the same whether the symbol has 3 alerts or 500', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);

  const many = Array.from({ length: 500 }, (_, i) => alert(i + 1, 'AAPL', 1000 + i, 'above'));
  await cache.warmUp(many);

  const result = await cache.findMatches('AAPL', 'above', 190);

  // The naive cache read all 500 on every price. This one reads none of them.
  assert.equal(result.comparisons, 0);
  assert.deepEqual(result.matches, []);
});

test('the alert details come back with the match', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);
  await cache.warmUp([alert(7, 'AAPL', 190, 'above', 42)]);

  const { matches } = await cache.findMatches('AAPL', 'above', 191);

  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0], { id: 7, user_id: 42, symbol: 'AAPL', target_price: 190, direction: 'above' });
});

test('a triggered alert is removed from the set and from the details hash', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);
  await cache.warmUp([alert(7, 'AAPL', 190, 'above')]);

  await cache.remove('AAPL', 'above', { id: 7 });

  assert.equal(redis.zsets.get('alerts:AAPL:above').size, 0);
  assert.equal(redis.hashes.get('alerts:AAPL:data').size, 0);
});

test('warm-up writes one member per alert under the symbol/direction key', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);

  const written = await cache.warmUp([
    alert(1, 'AAPL', 190, 'above'),
    alert(2, 'AAPL', 190, 'below'),
    alert(3, 'MSFT', 400, 'above'),
  ]);

  assert.equal(written, 3);
  assert.equal(redis.zsets.get('alerts:AAPL:above').size, 1);
  assert.equal(redis.zsets.get('alerts:AAPL:below').size, 1);
  assert.equal(redis.zsets.get('alerts:MSFT:above').size, 1);
  assert.equal(redis.hashes.get('alerts:AAPL:data').size, 2);
});

test('a corrupt detail row is skipped instead of crashing the engine', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);
  await cache.warmUp([alert(1, 'AAPL', 190, 'above')]);
  await redis.hset('alerts:AAPL:data', '1', 'not json');

  const result = await cache.findMatches('AAPL', 'above', 195);

  assert.deepEqual(result.matches, []);
  assert.equal(result.comparisons, 1);
});
