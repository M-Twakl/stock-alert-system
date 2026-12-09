'use strict';

const defaultDb = require('./db');

function parseTrigger(fields) {
  const map = {};
  for (let i = 0; i < fields.length; i += 2) {
    map[fields[i]] = fields[i + 1];
  }

  return {
    alertId: Number(map.alert_id),
    userId: Number(map.user_id),
    symbol: map.symbol,
    direction: map.direction,
    targetPrice: Number(map.target_price),
    triggerPrice: Number(map.price),
    priceTsMs: Number(map.ts),
  };
}

/**
 * R5 + T3: turn a trigger event into a notification row.
 *
 * Naive: the update has no status guard, so the same trigger event processed
 * twice produces two notifications. Phase 3 replaces this with
 *   update ... where id = $1 and status = 'active'
 * and notifies only when exactly one row changed.
 */
async function notify(trigger, { db = defaultDb, now = Date.now } = {}) {
  const updated = await db.markTriggeredNaive(trigger.alertId);
  if (updated === 0) {
    return { notified: false, reason: 'alert_not_found' };
  }

  const latencyMs = trigger.priceTsMs ? Math.max(0, now() - trigger.priceTsMs) : null;

  const id = await db.insertNotification({ ...trigger, latencyMs });

  return { notified: true, notificationId: id, latencyMs };
}

module.exports = { notify, parseTrigger };
