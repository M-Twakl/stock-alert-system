'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { notify, parseTrigger } = require('../src/notifier');

/**
 * Stands in for the alerts table plus the conditional update:
 * only the first claim of an alert id changes a row.
 */
function fakeDb({ known = true } = {}) {
  const notifications = [];
  const status = new Map();

  return {
    notifications,
    async claimAndNotify(notification) {
      if (!known) {
        return { notified: false, reason: 'alert_not_found' };
      }

      const current = status.get(notification.alertId) || 'active';
      if (current !== 'active') {
        // update ... where id = ? and status = 'active' matched nothing
        return { notified: false, reason: 'already_triggered' };
      }

      status.set(notification.alertId, 'triggered');
      notifications.push(notification);
      return { notified: true, notificationId: notifications.length };
    },
  };
}

const trigger = {
  alertId: 7,
  userId: 42,
  symbol: 'AAPL',
  direction: 'above',
  targetPrice: 190,
  triggerPrice: 190.5,
  priceTsMs: 1700000000000,
};

test('a trigger event becomes a notification row with its latency', async () => {
  const db = fakeDb();
  const result = await notify(trigger, { db, now: () => 1700000000042 });

  assert.equal(result.notified, true);
  assert.equal(result.latencyMs, 42);
  assert.equal(db.notifications.length, 1);
  assert.equal(db.notifications[0].symbol, 'AAPL');
});

test('T3 fix: replaying the same trigger 10 times writes exactly one notification', async () => {
  const db = fakeDb();

  const results = [];
  for (let i = 0; i < 10; i += 1) {
    results.push(await notify(trigger, { db, now: () => 1700000000000 }));
  }

  assert.equal(db.notifications.length, 1);
  assert.equal(results.filter((r) => r.notified).length, 1);
  assert.equal(results.filter((r) => !r.notified && r.reason === 'already_triggered').length, 9);
});

test('an unknown alert is not notified', async () => {
  const db = fakeDb({ known: false });
  const result = await notify(trigger, { db });

  assert.equal(result.notified, false);
  assert.equal(result.reason, 'alert_not_found');
  assert.equal(db.notifications.length, 0);
});

test('a trigger event is parsed from the flat stream fields', () => {
  const parsed = parseTrigger([
    'alert_id', '7', 'user_id', '42', 'symbol', 'AAPL', 'direction', 'above',
    'target_price', '190', 'price', '190.5', 'ts', '1700000000000',
  ]);

  assert.deepEqual(parsed, trigger);
});
