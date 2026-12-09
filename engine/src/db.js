'use strict';

const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool(config.postgres);

pool.on('error', (err) => {
  console.error(`[postgres] idle client error: ${err.message}`);
});

async function query(text, params) {
  return pool.query(text, params);
}

/** Block until migrations have created the tables this service needs. */
async function waitForSchema({ attempts = 60, delayMs = 2000 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const { rows } = await query("select to_regclass('public.alerts') as alerts, to_regclass('public.notifications') as notifications");
      if (rows[0].alerts && rows[0].notifications) return true;
      console.log(`[postgres] tables not ready yet (attempt ${attempt}/${attempts})`);
    } catch (err) {
      console.log(`[postgres] not reachable yet: ${err.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error('Postgres did not become ready in time');
}

/** Every active alert, used to warm the cache on startup (R3). */
async function loadActiveAlerts() {
  const { rows } = await query(
    "select id, user_id, symbol, target_price::float8 as target_price, direction from alerts where status = 'active' order by id"
  );
  return rows;
}

/**
 * Naive trigger handling (Phase 1).
 *
 * No guard on the current status, so replaying the same trigger event writes a
 * second notification. T3 is exactly this: the conditional update is missing.
 */
async function markTriggeredNaive(alertId) {
  const result = await query(
    "update alerts set status = 'triggered', triggered_at = now() where id = $1",
    [alertId]
  );
  return result.rowCount;
}

async function insertNotification(notification) {
  const { rows } = await query(
    `insert into notifications
       (alert_id, user_id, symbol, direction, target_price, trigger_price, price_ts_ms, latency_ms, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, now())
     returning id`,
    [
      notification.alertId,
      notification.userId,
      notification.symbol,
      notification.direction,
      notification.targetPrice,
      notification.triggerPrice,
      notification.priceTsMs,
      notification.latencyMs,
    ]
  );
  return rows[0].id;
}

async function close() {
  await pool.end();
}

module.exports = {
  query,
  pool,
  waitForSchema,
  loadActiveAlerts,
  markTriggeredNaive,
  insertNotification,
  close,
};
