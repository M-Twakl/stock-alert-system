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
 * T3 fix: claim the alert and write its notification in one transaction.
 *
 * The update carries "and status = 'active'". The first handling of a trigger
 * changes one row and gets a notification; every replay changes zero rows, so
 * it is ignored. At-least-once delivery stops being a problem here.
 */
async function claimAndNotify(notification) {
  const client = await pool.connect();

  try {
    await client.query('begin');

    const claimed = await client.query(
      "update alerts set status = 'triggered', triggered_at = now() where id = $1 and status = 'active'",
      [notification.alertId]
    );

    if (claimed.rowCount !== 1) {
      await client.query('rollback');
      return { notified: false, reason: claimed.rowCount === 0 ? 'already_triggered' : 'alert_not_found' };
    }

    const { rows } = await client.query(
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

    await client.query('commit');

    return { notified: true, notificationId: rows[0].id };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function close() {
  await pool.end();
}

module.exports = {
  query,
  pool,
  waitForSchema,
  loadActiveAlerts,
  claimAndNotify,
  close,
};
