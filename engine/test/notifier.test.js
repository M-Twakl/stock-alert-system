'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { notify, parseTrigger } = require('../src/notifier');

function fakeDb({ rowsForAlert = 1 } = {}) {
  const notifications = [];
  return {
    notifications,
    async markTriggeredNaive(alertId) {
      // Phase 1: the update has no "and status = 'active'" guard, so it reports
      // a changed row every single time the same trigger arrives.
      return rowsForAlert;
    },
    async insertNotification(notification) {
      notifications.push(notification);
      return notifications.length;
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

test('T3: replaying the same trigger 10 times writes 10 notifications in naive mode', async () => {
  const db = fakeDb();

  for (let i = 0; i < 10; i += 1) {
    await notify(trigger, { db, now: () => 1700000000000 });
  }

  // This is the bug the Phase 3 conditional update removes.
  assert.equal(db.notifications.length, 10);
});

test('an unknown alert is not notified', async () => {
  const db = fakeDb({ rowsForAlert: 0 });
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
