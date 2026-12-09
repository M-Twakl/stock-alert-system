'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { matchPrice, parsePriceMessage } = require('../src/matcher');
const { NaiveHashCache } = require('../src/cache/naive');

function fakeRedis(initial = {}) {
  const hashes = new Map(Object.entries(initial));

  return {
    hashes,
    async hgetall(key) {
      const hash = hashes.get(key);
      return hash ? Object.fromEntries(hash) : null;
    },
    async hset(key, field, value) {
      if (!hashes.has(key)) hashes.set(key, new Map());
      hashes.get(key).set(field, value);
      return 1;
    },
    async hdel(key, field) {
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

const stats = () => ({ comparisons: 0 });

function fakeBroker() {
  const published = [];
  return {
    published,
    async publishTrigger(trigger) {
      published.push(trigger);
    },
  };
}

test('a price message is parsed from the flat stream fields', () => {
  const parsed = parsePriceMessage('1-0', ['symbol', 'AAPL', 'price', '190.12', 'ts', '1700000000000']);
  assert.deepEqual(parsed, { id: '1-0', symbol: 'AAPL', price: 190.12, ts: 1700000000000 });
});

test('a crossed alert is published to the triggers stream and removed from the cache', async () => {
  const redis = fakeRedis();
  const cache = new NaiveHashCache(redis);
  await cache.warmUp([{ id: 7, user_id: 42, symbol: 'AAPL', target_price: 190, direction: 'above' }]);

  const counter = stats();
  const broker = fakeBroker();
  const published = await matchPrice({ symbol: 'AAPL', price: 190.5, ts: 1700000000000 }, { cache, broker, stats: counter });

  assert.equal(published, 1);
  assert.equal(broker.published.length, 1);
  assert.equal(redis.hashes.get('alerts:AAPL:above').size, 0);

  const trigger = broker.published[0];
  assert.equal(trigger.alertId, 7);
  assert.equal(trigger.userId, 42);
  assert.equal(trigger.symbol, 'AAPL');
  assert.equal(trigger.direction, 'above');
  assert.equal(trigger.price, 190.5);
  assert.equal(trigger.ts, 1700000000000);
});

test('the same price twice does not publish the trigger twice', async () => {
  const redis = fakeRedis();
  const cache = new NaiveHashCache(redis);
  await cache.warmUp([{ id: 7, user_id: 42, symbol: 'AAPL', target_price: 190, direction: 'above' }]);

  const counter = stats();
  const broker = fakeBroker();
  const price = { symbol: 'AAPL', price: 190.5, ts: 1700000000000 };

  await matchPrice(price, { cache, broker, stats: counter });
  const second = await matchPrice(price, { cache, broker, stats: counter });

  assert.equal(second, 0);
  assert.equal(broker.published.length, 1);
});

test('comparisons are counted for the benchmark', async () => {
  const redis = fakeRedis();
  const cache = new NaiveHashCache(redis);
  await cache.warmUp([
    { id: 1, user_id: 1, symbol: 'AAPL', target_price: 1000, direction: 'above' },
    { id: 2, user_id: 1, symbol: 'AAPL', target_price: 1001, direction: 'above' },
    { id: 3, user_id: 1, symbol: 'AAPL', target_price: 50, direction: 'below' },
  ]);

  const counter = stats();
  await matchPrice({ symbol: 'AAPL', price: 190, ts: Date.now() }, { cache, broker: fakeBroker(), stats: counter });

  // two "above" alerts plus one "below" alert were read and compared
  assert.equal(counter.comparisons, 3);
});
