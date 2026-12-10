'use strict';

/**
 * Replay the same trigger event N times, which is what "at least once delivery"
 * looks like in production. In the naive implementation every replay becomes
 * another notification (T3); the Phase 3 branch makes the replays harmless.
 *
 *   docker compose exec engine node scripts/replay-trigger.js --alert-id 1 --times 10
 *   docker compose exec engine node scripts/replay-trigger.js --symbol AAPL --latest --times 10
 */

const Redis = require('ioredis');
const { Pool } = require('pg');

function flag(name) {
  return process.argv.includes(`--${name}`);
}

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1 || index + 1 >= process.argv.length) return fallback;
  return process.argv[index + 1];
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const alertId = Number(arg('alert-id', NaN));
  const latest = flag('latest');
  const symbol = arg('symbol', null);
  const times = Math.max(1, Number(arg('times', 10)));

  if (!Number.isFinite(alertId) && !latest) {
    console.error('Pass the alert to replay: --alert-id 42, or --symbol AAPL --latest for the newest one.');
    process.exit(2);
  }

  const pool = new Pool({
    host: process.env.DB_HOST || 'postgres',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_DATABASE || 'stock_alerts',
    user: process.env.DB_USERNAME || 'stock',
    password: process.env.DB_PASSWORD || 'stock',
  });

  const columns = 'select id, user_id, symbol, direction, target_price::float8 as target_price from alerts';

  const { rows } = latest
    ? await pool.query(
        `${columns} where ($1::text is null or symbol = $1) order by id desc limit 1`,
        [symbol]
      )
    : await pool.query(`${columns} where id = $1`, [alertId]);

  if (rows.length === 0) {
    console.error(latest
      ? `no alert found${symbol ? ` for ${symbol}` : ''}`
      : `alert #${alertId} does not exist`);
    await pool.end();
    process.exit(1);
  }

  const alert = rows[0];
  const resolvedId = alert.id;
  const redis = new Redis({
    host: process.env.REDIS_HOST || 'redis',
    port: Number(process.env.REDIS_PORT || 6379),
    password: process.env.REDIS_PASSWORD || undefined,
  });

  const before = await countNotifications(pool, resolvedId);
  console.log(`alert #${resolvedId}: ${alert.symbol} ${alert.direction} ${alert.target_price}, notifications so far: ${before}`);
  console.log(`replaying the same trigger ${times} times onto the "${process.env.TRIGGER_STREAM || 'triggers'}" stream`);

  for (let i = 0; i < times; i += 1) {
    await redis.xadd(
      process.env.TRIGGER_STREAM || 'triggers',
      '*',
      'alert_id', String(alert.id),
      'user_id', String(alert.user_id),
      'symbol', alert.symbol,
      'direction', alert.direction,
      'target_price', String(alert.target_price),
      'price', String(alert.target_price),
      'ts', String(Date.now())
    );
  }

  await sleep(3000);
  const after = await countNotifications(pool, resolvedId);

  console.log('');
  console.log(`notifications for alert #${resolvedId}: ${before} before, ${after} after (${after - before} new)`);
  if (after - before > 1) {
    console.log('One trigger event was handled more than once: that is T3 in the naive implementation.');
  }

  await redis.quit();
  await pool.end();
}

async function countNotifications(pool, alertId) {
  const { rows } = await pool.query('select count(*)::int as count from notifications where alert_id = $1', [alertId]);
  return rows[0].count;
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
