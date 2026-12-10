'use strict';

/**
 * Phase 4: fill the latency histogram in one command.
 *
 *   docker compose exec engine node scripts/latency-run.js
 *
 * It creates a batch of alerts just above a known price, then walks the price up
 * through them one cent at a time. Each price crosses exactly one alert, so the
 * notifications that come back are a clean sample of "how long does an alert take
 * from the price being produced to the notification being stored?".
 *
 * It then reads the distribution back from the API (the same numbers the /latency
 * page draws as bars), prints it in the terminal, and records p50/p95/p99 on the
 * benchmark page.
 *
 * Flags:
 *   --alerts 200             how many alerts to create and cross
 *   --prices-per-second 10   how fast to walk the price up
 *   --symbol LATENCY         symbol to use (kept apart from the demo symbols)
 *   --cleanup                remove this run's rows and exit
 */

const Redis = require('ioredis');
const { Pool } = require('pg');
const { publishPrice, closePublisher } = require('./lib/publish');

const API = process.env.API_BASE || 'http://api:8000';
const USER_ID = 999998; // marks latency-run rows, never a real user

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  if (index + 1 >= process.argv.length || String(process.argv[index + 1]).startsWith('--')) return true;
  return process.argv[index + 1];
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const num = (value) => Number(value).toLocaleString('en-US');

function pool() {
  return new Pool({
    host: process.env.DB_HOST || 'postgres',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_DATABASE || 'stock_alerts',
    user: process.env.DB_USERNAME || 'stock',
    password: process.env.DB_PASSWORD || 'stock',
  });
}

async function redisClient() {
  return new Redis({
    host: process.env.REDIS_HOST || 'redis',
    port: Number(process.env.REDIS_PORT || 6379),
    password: process.env.REDIS_PASSWORD || undefined,
  });
}

async function cleanup({ symbol, db, redis, quiet = false }) {
  const alerts = await db.query('delete from alerts where user_id = $1 and symbol = $2', [USER_ID, symbol]);
  const notifications = await db.query('delete from notifications where symbol = $1', [symbol]);

  let cursor = '0';
  let keys = 0;
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', `alerts:${symbol}:*`, 'COUNT', 500);
    cursor = next;
    if (found.length > 0) {
      await redis.del(...found);
      keys += found.length;
    }
  } while (cursor !== '0');

  await redis.del(`price:${symbol}`);

  if (!quiet) {
    console.log(`cleanup: removed ${num(alerts.rowCount)} alerts, ${num(notifications.rowCount)} notifications and ${keys} cache key(s) for ${symbol}`);
  }

  return { alerts: alerts.rowCount, notifications: notifications.rowCount };
}

/** How many alerts of this symbol are in the cache right now, whatever shape it is. */
async function cachedCount(redis, symbol, direction) {
  const key = `alerts:${symbol}:${direction}`;
  const type = await redis.type(key);
  if (type === 'zset') return Number(await redis.zcard(key));
  if (type === 'hash') return Number(await redis.hlen(key));
  return 0;
}

async function createAlerts({ symbol, count }) {
  const targets = [];
  for (let i = 0; i < count; i += 1) {
    targets.push(Number((100 + (i + 1) * 0.01).toFixed(2)));
  }

  const response = await fetch(`${API}/api/alerts/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ user_id: USER_ID, symbol, direction: 'above', target_prices: targets }),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`bulk create failed: HTTP ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }

  return body.data;
}

/**
 * Walk the price up one cent at a time from 100.00. Push i sets the price to
 * 100 + (i+1)/100, which is exactly the i-th alert's target.
 */
async function walkThePrice({ redis, symbol, pricesPerSecond, count }) {
  const stream = process.env.PRICE_STREAM || 'prices';
  const intervalMs = 1000 / pricesPerSecond;
  const startedAt = Date.now();

  for (let i = 0; i < count; i += 1) {
    const due = startedAt + i * intervalMs;
    const wait = due - Date.now();
    if (wait > 0) await sleep(wait);

    const price = Number((100 + (i + 1) * 0.01).toFixed(2));
    await publishPrice(redis, symbol, price);
    await redis.set(`price:${symbol}`, String(price));
  }

  return { pushed: count, elapsedMs: Date.now() - startedAt };
}

async function waitForNotifications(db, symbol, expected, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let seen = 0;

  while (Date.now() < deadline) {
    const { rows } = await db.query('select count(*)::int as count from notifications where symbol = $1', [symbol]);
    seen = rows[0].count;
    if (seen >= expected) return seen;
    await sleep(250);
  }

  return seen;
}

function bar(count, max, width = 40) {
  if (max === 0 || count === 0) return '';
  return '#'.repeat(Math.max(1, Math.round((count / max) * width)));
}

async function main() {
  const symbol = String(arg('symbol', 'LATENCY')).toUpperCase();
  const alertCount = Number(arg('alerts', 200));
  const pricesPerSecond = Number(arg('prices-per-second', 10));
  const cleanupOnly = arg('cleanup', false) === true;

  const db = pool();
  const redis = await redisClient();

  if (cleanupOnly) {
    await cleanup({ symbol, db, redis });
    await db.end();
    await redis.quit();
    return;
  }

  const health = await fetch(`${API}/api/health`).then((r) => r.json()).catch(() => ({}));
  const mode = health.implementation || 'naive';

  console.log(`mode: ${mode}   symbol: ${symbol}`);
  console.log('clearing the previous run so the histogram only holds this one ...');
  await cleanup({ symbol, db, redis, quiet: true });

  console.log(`creating ${num(alertCount)} alerts from 100.01 up to ${(100 + alertCount * 0.01).toFixed(2)} ...`);
  const created = await createAlerts({ symbol, count: alertCount });
  console.log(`  ${num(created.created)} alerts stored and ${num(created.cached)} cached`);

  // Wait until the matching engine can actually see them, so the first prices are
  // not measured against an empty cache.
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const cached = await cachedCount(redis, symbol, 'above');
    if (cached >= alertCount) break;
    await sleep(250);
  }
  console.log(`  cache holds ${num(await cachedCount(redis, symbol, 'above'))} of them`);

  console.log('');
  console.log(`walking the price from 100.00 to ${(100 + alertCount * 0.01).toFixed(2)} at ${pricesPerSecond} prices/s ...`);
  const walk = await walkThePrice({ redis, symbol, pricesPerSecond, count: alertCount });
  console.log(`  pushed ${num(walk.pushed)} prices in ${(walk.elapsedMs / 1000).toFixed(1)}s`);

  console.log('waiting for the notifications ...');
  const delivered = await waitForNotifications(db, symbol, alertCount);

  const report = await fetch(`${API}/api/latency?symbol=${symbol}&sample=50000`).then((r) => r.json());
  const data = report.data || {};
  const percentiles = data.percentiles;

  if (!percentiles) {
    console.log('no notifications were recorded, so there is nothing to plot.');
    await db.end();
    await redis.quit();
    return;
  }

  const max = Math.max(...data.buckets.map((b) => b.count));
  const total = data.sample;

  console.log('');
  console.log('-------------- latency histogram --------------');
  for (const bucket of data.buckets) {
    const share = total === 0 ? 0 : Math.round((bucket.count / total) * 100);
    console.log(
      `${(bucket.label + ' ms').padStart(10)}  ${bar(bucket.count, max).padEnd(41)} ${String(num(bucket.count)).padStart(6)}  ${String(share).padStart(3)}%`
    );
  }
  console.log('----------------------------------------------');
  console.log(`notifications measured   ${num(total)} of ${num(delivered)} delivered`);
  console.log(`median (p50)             ${num(percentiles.p50)} ms`);
  console.log(`p90                      ${num(percentiles.p90)} ms`);
  console.log(`p95                      ${num(percentiles.p95)} ms`);
  console.log(`p99                      ${num(percentiles.p99)} ms`);
  console.log(`slowest                  ${num(percentiles.max)} ms`);
  console.log(`under 1 second           ${num(percentiles.under_1s)} of ${num(total)}`);
  console.log('');

  if (percentiles.under_1s === total) {
    console.log('Every alert arrived in under a second, which is the target in the brief.');
  } else {
    console.log(`${num(total - percentiles.under_1s)} alerts took longer than a second.`);
  }

  const metrics = [
    ['latency p50', percentiles.p50, 'ms'],
    ['latency p95', percentiles.p95, 'ms'],
    ['latency p99', percentiles.p99, 'ms'],
    ['latency max', percentiles.max, 'ms'],
  ];

  for (const [metric, value, unit] of metrics) {
    await fetch(`${API}/api/benchmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ phase: 'phase-4', scenario: 'latency', mode, metric, value, unit }),
    });
  }

  console.log(`${metrics.length} numbers recorded for the report page: ${API.replace(/\/api$/, '')}/benchmark`);
  console.log(`the histogram is on ${API.replace(/\/api$/, '')}/latency`);
  console.log('');
  console.log('remove this run\'s rows with:');
  console.log('  docker compose exec engine node scripts/latency-run.js --cleanup');

  await closePublisher();
  await db.end();
  await redis.quit();
}

main().catch((err) => {
  console.error(`latency run failed: ${err.message}`);
  process.exit(1);
});
