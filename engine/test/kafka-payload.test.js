'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { triggerFromPayload, deadLetterEnvelope, cacheEntryFromPayload } = require('../src/kafka-payload');

test('a trigger on the topic becomes the shape notify() already expects', () => {
  // This is the exact message the engine publishes to alerts.triggered.
  const payload = {
    alert_id: 42,
    user_id: 7,
    symbol: 'AAPL',
    direction: 'above',
    target_price: 190.5,
    price: 190.77,
    ts: 1765000000000,
  };

  const trigger = triggerFromPayload(payload);

  assert.deepStrictEqual(trigger, {
    alertId: 42,
    userId: 7,
    symbol: 'AAPL',
    direction: 'above',
    targetPrice: 190.5,
    triggerPrice: 190.77,
    priceTsMs: 1765000000000,
  });
});

test('numbers arrive as numbers even when JSON turned them into strings', () => {
  const trigger = triggerFromPayload({ alert_id: '42', user_id: '7', symbol: 'MSFT', direction: 'below', target_price: '1.50', price: '1.49', ts: '1765000000000' });

  assert.strictEqual(trigger.alertId, 42);
  assert.strictEqual(trigger.targetPrice, 1.5);
  assert.strictEqual(trigger.priceTsMs, 1765000000000);
});

test('the dead letter envelope keeps the original coordinates and the raw payload', () => {
  const value = Buffer.from('{"broken":');

  const envelope = deadLetterEnvelope({
    topic: 'alerts.triggered',
    partition: 3,
    offset: '1234',
    key: Buffer.from('AAPL'),
    value,
    error: new Error('Unexpected end of JSON input'),
    now: 1765000000000,
  });

  assert.strictEqual(envelope.source_topic, 'alerts.triggered');
  assert.strictEqual(envelope.source_partition, 3);
  assert.strictEqual(envelope.source_offset, '1234');
  assert.strictEqual(envelope.key, 'AAPL');
  assert.strictEqual(envelope.payload, '{"broken":');
  assert.match(envelope.error, /Unexpected end of JSON input/);
  assert.strictEqual(envelope.failed_at, new Date(1765000000000).toISOString());
});

test('a long error is cut to 500 characters so one bad message cannot bloat the topic', () => {
  const envelope = deadLetterEnvelope({ topic: 't', partition: 0, offset: 1, key: null, value: null, error: 'x'.repeat(2000) });
  assert.strictEqual(envelope.error.length, 500);
  assert.strictEqual(envelope.key, null);
  assert.strictEqual(envelope.payload, null);
});

test('an outbox row is read into the cache entry the sorted set stores', () => {
  const entry = cacheEntryFromPayload({ id: 9, user_id: 1, symbol: 'TSLA', target_price: 250.25, direction: 'below' });

  assert.deepStrictEqual(entry, { id: 9, user_id: 1, symbol: 'TSLA', target_price: 250.25, direction: 'below' });
});
