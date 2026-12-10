'use strict';

/**
 * T2 load test: what happens when one popular symbol has a lot of alerts.
 *
 *   docker compose exec engine node scripts/load-test-t2.js
 *
 * It creates 100,000 alerts on one symbol, then pushes prices for that symbol as
 * fast as the engine is asked to keep up with, and reports:
 *
 *   - comparisons per second the engine had to do
 *   - how far behind the engine fell (price produced -> price processed)
 *   - how much of the CPU the engine used
 *
 * The numbers are posted to the API, so the benchmark page at /benchmark fills in.
 * The same command works on every branch: the alerts go in through the API, and
 * the cache shape is whatever that branch uses.
 *
 * Flags:
 *   --alerts 100000          how many alerts to create on the symbol
 *   --prices-per-second 5    prices pushed for that symbol per second
 *   --seconds 20             how long to push prices
 *   --symbol LOADTEST        symbol to use
 *   --cleanup                remove the load-test alerts and stop
 *   --keep                   leave the alerts in place afterwards (default: keep)
 */

const Redis = require('ioredis');
const { Pool } = require('pg');
const { publishPrice, closePublisher } = require('./lib/publish');

const API = process.env.API_BASE || 'http://api:8000';
const USER_ID = 999999; // marks load-test rows, never a real user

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

/**
 * Engine numbers for the report. With more than one engine instance (the Kafka
 * branch runs two) each one only sees its share of the prices, so the per-second
 * numbers are added up here the same way the dashboard does it. On a single
 * instance there is nothing to add and the numbers are unchanged.
 */
async function engineStats(redis) {
  const single = await redis.hgetall('engine:stats');
  const keys = await redis.keys('engine:stats:*');

  const out = {};
  for (const [key, value] of Object.entries(single || {})) {
    const asNumber = Number(value);
    out[key] = Number.isFinite(asNumber) ? asNumber : value;
  }

  if (keys.length === 0) {
    return out;
  }

  const summed = { prices_per_sec: 0, comparisons_per_sec: 0, triggers_per_sec: 0 };
  let instances = 0;
  let busy = 0;
  let lagMs = 0;

  for (const key of keys) {
    const row = await redis.hgetall(key);
    if (!row || !row.updated_at_ms) continue;
    if (Date.now() - Number(row.updated_at_ms) > 5000) continue;

    instances += 1;
    for (const field of Object.keys(summed)) {
      summed[field] += Number(row[field] || 0);
    }
    busy += Number(row.busy_pct || 0);
    lagMs = Math.max(lagMs, Number(row.lag_ms || 0));
  }

  if (instances > 0) {
    Object.assign(out, summed);
    out.busy_pct = Math.round(busy / instances);
    out.lag_ms = lagMs;
    out.instances = instances;
  }

  return out;
}

async function cleanup({ symbol, db, redis, quiet = false }) {
  const deleted = await db.query('delete from alerts where user_id = $1 and symbol = $2', [USER_ID, symbol]);

  // remove whatever cache keys that symbol has, in either shape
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
    console.log(`cleanup: removed ${num(deleted.rowCount)} alerts from Postgres and ${keys} cache key(s) for ${symbol}`);
  }

  return deleted.rowCount;
}

async function createAlerts({ symbol, count }) {
  // Targets sit far above the price we are about to push, so nothing triggers:
  // the point of T2 is the cost of looking, not the cost of matching.
  const targets = [];
  for (let i = 0; i < count; i += 1) {
    targets.push(Number((10000 + i * 0.01).toFixed(2)));
  }

  const startedAt = Date.now();
  const response = await fetch(`${API}/api/alerts/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      user_id: USER_ID,
      symbol,
      direction: 'above',
      target_prices: targets,
    }),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`bulk create failed: HTTP ${response.status} ${JSON.stringify(body).slice(0, 400)}`);
  }

  return { ...body.data, elapsedMs: Date.now() - startedAt };
}

async function pushPrices({ redis, symbol, pricesPerSecond, seconds, samples }) {
  const stream = process.env.PRICE_STREAM || 'prices';
  const total = Math.max(1, Math.round(pricesPerSecond * seconds));
  const intervalMs = 1000 / pricesPerSecond;

  let price = 100;
  let pushed = 0;
  const startedAt = Date.now();

  for (let i = 0; i < total; i += 1) {
    const due = startedAt + i * intervalMs;
    const wait = due - Date.now();
    if (wait > 0) await sleep(wait);

    price = Number(Math.max(1, price * (1 + (Math.random() - 0.5) * 0.002)).toFixed(2));

    await publishPrice(redis, symbol, price);
    await redis.set(`price:${symbol}`, String(price));
    pushed += 1;

    if (i % 5 === 0) {
      samples.push(await engineStats(redis));
    }
  }

  return { pushed, elapsedMs: Date.now() - startedAt, lastPrice: price };
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function max(values) {
  return values.length === 0 ? 0 : Math.max(...values);
}

async function record({ mode, metrics }) {
  const rows = [];
  for (const [metric, value, unit] of metrics) {
    rows.push({ phase: 'phase-2', scenario: 'T2', mode, metric, value, unit });
  }

  for (const row of rows) {
    await fetch(`${API}/api/benchmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...row, notes: row.notes || null }),
    });
  }

  return rows.length;
}

async function main() {
  const symbol = String(arg('symbol', 'LOADTEST')).toUpperCase();
  const alertCount = Number(arg('alerts', 100000));
  const pricesPerSecond = Number(arg('prices-per-second', 5));
  const seconds = Number(arg('seconds', 20));
  const cleanupOnly = arg('cleanup', false) === true;
  const keep = arg('keep', true) !== false;

  const db = pool();
  const redis = await redisClient();

  const health = await fetch(`${API}/api/health`).then((r) => r.json()).catch(() => ({}));
  const mode = health.implementation || 'naive';

  if (cleanupOnly) {
    await cleanup({ symbol, db, redis });
    await db.end();
    await redis.quit();
    return;
  }

  console.log(`mode: ${mode}   symbol: ${symbol}`);
  console.log(`creating ${num(alertCount)} alerts on ${symbol} ...`);
  const created = await createAlerts({ symbol, count: alertCount });
  console.log(`  ${num(created.created)} alerts stored and ${num(created.cached)} cached in ${num(created.elapsedMs)} ms`);

  const before = await engineStats(redis);
  console.log(`engine before: lag ${before.lag_ms || 0} ms, comparisons/sec ${num(before.comparisons_per_sec || 0)}, cpu ${before.cpu_pct || 0}%`);
  console.log('');
  console.log(`pushing ${pricesPerSecond} prices/sec for ${symbol} for ${seconds}s ...`);

  const samples = [];
  const pushed = await pushPrices({ redis, symbol, pricesPerSecond, seconds, samples });

  console.log(`  pushed ${num(pushed.pushed)} prices in ${(pushed.elapsedMs / 1000).toFixed(1)}s`);
  console.log('letting the engine drain for 10s ...');
  const settle = [];
  for (let i = 0; i < 20; i += 1) {
    await sleep(500);
    settle.push(await engineStats(redis));
  }

  const during = samples.filter((s) => s.lag_ms !== undefined);
  const lagValues = during.map((s) => Number(s.lag_ms) || 0);
  const comparisonValues = during.map((s) => Number(s.comparisons_per_sec) || 0);
  const cpuValues = during.map((s) => Number(s.cpu_pct) || 0);
  const busyValues = during.map((s) => Number(s.busy_pct) || 0);
  const processedDuring = during.map((s) => Number(s.prices_per_sec) || 0);

  const final = settle[settle.length - 1] || {};
  const peakLag = max(lagValues);
  const medianLag = median(lagValues);
  const peakComparisons = max(comparisonValues);
  const medianComparisons = median(comparisonValues);
  const peakCpu = max(cpuValues);
  const peakBusy = max(busyValues);
  const processedPerSecond = median(processedDuring);
  const finalLag = Number(final.lag_ms) || 0;

  console.log('');
  console.log('---------------- T2 result ----------------');
  console.log(`alerts on ${symbol}          ${num(alertCount)}`);
  console.log(`prices pushed              ${num(pushed.pushed)} (${pricesPerSecond}/s)`);
  console.log(`engine throughput          ${num(processedPerSecond)} prices/s (all symbols)`);
  console.log(`comparisons per second     ${num(medianComparisons)} median, ${num(peakComparisons)} peak`);
  console.log(`engine lag                 ${num(medianLag)} ms median, ${num(peakLag)} ms peak`);
  console.log(`engine busy                ${peakBusy}% of the time`);
  console.log(`engine cpu                 ${peakCpu}% of one core`);
  console.log(`lag 10s after the run      ${num(finalLag)} ms`);
  console.log('-------------------------------------------');

  let verdict;
  if (peakLag > 1000) {
    verdict = `The engine fell behind: a price waited up to ${num(peakLag)} ms before it was even looked at.`;
  } else {
    verdict = 'The engine kept up with this symbol.';
  }
  console.log(verdict);
  console.log(finalLag < 500
    ? `It caught up after the run (lag back to ${num(finalLag)} ms), because nothing was still being pushed.`
    : `It was still ${num(finalLag)} ms behind 10s after the run.`);
  console.log('');

  const written = await record({
    mode,
    metrics: [
      ['engine lag (median)', medianLag, 'ms'],
      ['engine lag (peak)', peakLag, 'ms'],
      ['comparisons per second', peakComparisons, 'per second'],
      ['engine busy', peakBusy, '%'],
      ['engine cpu', peakCpu, '% of one core'],
    ],
  });

  console.log(`${written} numbers recorded for the benchmark page: ${API.replace(/\/api$/, '')}/benchmark`);

  if (keep) {
    console.log(`the ${num(alertCount)} load-test alerts are still there. Remove them with:`);
    console.log(`  docker compose exec engine node scripts/load-test-t2.js --cleanup`);
  } else {
    await cleanup({ symbol, db, redis });
  }

  await closePublisher();
  await db.end();
  await redis.quit();
}

main().catch((err) => {
  console.error(`load test failed: ${err.message}`);
  process.exit(1);
});
