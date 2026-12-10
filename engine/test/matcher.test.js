'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { matchPrice, parsePriceMessage } = require('../src/matcher');
const { SortedSetCache } = require('../src/cache/sorted');
const { fakeRedis, alert } = require('./helpers/fake-redis');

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

test('a crossed alert is published to the triggers stream and removed from the set', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);
  await cache.warmUp([alert(7, 'AAPL', 190, 'above', 42)]);

  const counter = stats();
  const broker = fakeBroker();
  const published = await matchPrice({ symbol: 'AAPL', price: 190.5, ts: 1700000000000 }, { cache, broker, stats: counter });

  assert.equal(published, 1);
  assert.equal(broker.published.length, 1);
  assert.equal(redis.zsets.get('alerts:AAPL:above').size, 0);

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
  const cache = new SortedSetCache(redis);
  await cache.warmUp([alert(7, 'AAPL', 190, 'above')]);

  const counter = stats();
  const broker = fakeBroker();
  const price = { symbol: 'AAPL', price: 190.5, ts: 1700000000000 };

  await matchPrice(price, { cache, broker, stats: counter });
  const second = await matchPrice(price, { cache, broker, stats: counter });

  assert.equal(second, 0);
  assert.equal(broker.published.length, 1);
});

test('comparisons count the candidates, not every alert of the symbol', async () => {
  const redis = fakeRedis();
  const cache = new SortedSetCache(redis);
  await cache.warmUp([
    alert(1, 'AAPL', 1000, 'above'),
    alert(2, 'AAPL', 1001, 'above'),
    alert(3, 'AAPL', 50, 'below'),
  ]);

  const counter = stats();
  await matchPrice({ symbol: 'AAPL', price: 190, ts: Date.now() }, { cache, broker: fakeBroker(), stats: counter });

  // Nothing was reached at 190, so nothing was compared. On the naive branch this
  // was 3: every alert of the symbol, on every price.
  assert.equal(counter.comparisons, 0);
});
