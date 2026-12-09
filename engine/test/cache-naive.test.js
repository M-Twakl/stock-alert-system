'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { NaiveHashCache } = require('../src/cache/naive');

function fakeRedis(initial = {}) {
  const hashes = new Map(Object.entries(initial));
  const calls = { hgetall: [], hset: [], hdel: [] };

  return {
    hashes,
    calls,
    async hgetall(key) {
      calls.hgetall.push(key);
      const hash = hashes.get(key);
      if (!hash) return null;
      return Object.fromEntries(hash);
    },
    async hset(key, field, value) {
      calls.hset.push([key, field, value]);
      if (!hashes.has(key)) hashes.set(key, new Map());
      hashes.get(key).set(field, value);
      return 1;
    },
    async hdel(key, field) {
      calls.hdel.push([key, field]);
      hashes.get(key)?.delete(field);
      return 1;
    },
    pipeline() {
      const queued = [];
      const pipeline = {
        hset: (...args) => { queued.push(args); return pipeline; },
        exec: async () => {
          for (const args of queued) await this.hset(...args);
          return [];
        },
      };
      return pipeline;
    },
  };
}

function alert(id, symbol, target, direction, userId = 1) {
  return { id, user_id: userId, symbol, target_price: target, direction };
}

test('an "above" alert matches when the price reaches the target', async () => {
  const redis = fakeRedis();
  const cache = new NaiveHashCache(redis);
  await cache.warmUp([alert(1, 'AAPL', 190, 'above'), alert(2, 'AAPL', 200, 'above')]);

  const low = await cache.findMatches('AAPL', 'above', 189.99);
  assert.deepEqual(low.matches, []);
  assert.equal(low.comparisons, 2);

  const high = await cache.findMatches('AAPL', 'above', 190);
  assert.deepEqual(high.matches.map((m) => m.id), [1]);
});

test('a "below" alert matches when the price falls to the target', async () => {
  const redis = fakeRedis();
  const cache = new NaiveHashCache(redis);
  await cache.warmUp([alert(1, 'TSLA', 240, 'below'), alert(2, 'TSLA', 200, 'below')]);

  const result = await cache.findMatches('TSLA', 'below', 240);
  assert.deepEqual(result.matches.map((m) => m.id), [1]);

  // below 199 both "below" targets are crossed
  const deeper = await cache.findMatches('TSLA', 'below', 199);
  assert.deepEqual(deeper.matches.map((m) => m.id).sort(), [1, 2]);
});

test('the naive lookup reads every alert of the symbol, which is the cost T2 measures', async () => {
  const redis = fakeRedis();
  const cache = new NaiveHashCache(redis);
  const many = Array.from({ length: 500 }, (_, i) => alert(i + 1, 'AAPL', 1000 + i, 'above'));
  await cache.warmUp(many);

  const result = await cache.findMatches('AAPL', 'above', 190);
  assert.equal(result.comparisons, 500);
  assert.deepEqual(result.matches, []);
});

test('a corrupt member is skipped instead of crashing the engine', async () => {
  const redis = fakeRedis({ 'alerts:AAPL:above': new Map([['1', 'not json'], ['2', JSON.stringify(alert(2, 'AAPL', 100, 'above'))]]) });
  const cache = new NaiveHashCache(redis);

  const result = await cache.findMatches('AAPL', 'above', 190);
  assert.deepEqual(result.matches.map((m) => m.id), [2]);
  assert.equal(result.comparisons, 2);
});

test('warm-up writes every alert into its symbol/direction hash', async () => {
  const redis = fakeRedis();
  const cache = new NaiveHashCache(redis);
  const written = await cache.warmUp([alert(1, 'AAPL', 190, 'above'), alert(2, 'AAPL', 190, 'below'), alert(3, 'MSFT', 400, 'above')]);

  assert.equal(written, 3);
  assert.equal(redis.hashes.get('alerts:AAPL:above').size, 1);
  assert.equal(redis.hashes.get('alerts:AAPL:below').size, 1);
  assert.equal(redis.hashes.get('alerts:MSFT:above').size, 1);
});
