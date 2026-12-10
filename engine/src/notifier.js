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
 * R5 + T3 fix: turn a trigger event into a notification row, once.
 *
 * The claim is a conditional update (where id = $1 and status = 'active').
 * A duplicate delivery finds the alert already triggered, changes no rows, and
 * writes nothing. The notification and the status change share one transaction,
 * so a crash between them cannot produce a notification for an unclaimed alert.
 */
async function notify(trigger, { db = defaultDb, now = Date.now } = {}) {
  const latencyMs = trigger.priceTsMs ? Math.max(0, now() - trigger.priceTsMs) : null;

  const result = await db.claimAndNotify({ ...trigger, latencyMs });

  if (!result.notified) {
    return { notified: false, reason: result.reason || 'already_triggered' };
  }

  return { notified: true, notificationId: result.notificationId, latencyMs };
}

module.exports = { notify, parseTrigger };
