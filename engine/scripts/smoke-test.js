'use strict';

/**
 * One-command end-to-end check for the naive baseline:
 *   price in Redis -> POST /api/alerts -> matching engine -> notification row.
 *
 * Run it inside the stack, for example:
 *   docker compose exec engine node scripts/smoke-test.js
 *
 * Exit code 0 means an alert created through the API turned into a notification.
 */

const Redis = require('ioredis');

const API = process.env.API_BASE || 'http://api:8000';
const SYMBOL = process.env.SMOKE_SYMBOL || 'AAPL';
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 60000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const redis = new Redis({
    host: process.env.REDIS_HOST || 'redis',
    port: Number(process.env.REDIS_PORT || 6379),
    password: process.env.REDIS_PASSWORD || undefined,
  });

  const health = await fetch(`${API}/api/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));
  console.log(`health: ${JSON.stringify(health)}`);

  let price = null;
  for (let i = 0; i < 30 && price === null; i += 1) {
    const raw = await redis.get(`price:${SYMBOL}`);
    if (raw !== null) price = Number(raw);
    else await sleep(1000);
  }

  if (price === null) {
    console.error(`No price for ${SYMBOL} in Redis yet. Is the simulator running?`);
    await redis.quit();
    process.exit(1);
  }

  // A target already on the crossed side, so the next price update triggers it.
  const target = Number((price * 0.999).toFixed(2));
  console.log(`current ${SYMBOL} price ${price}, creating an "above ${target}" alert`);

  const created = await fetch(`${API}/api/alerts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ user_id: 1, symbol: SYMBOL, target_price: target, direction: 'above' }),
  });

  const body = await created.json();
  if (!created.ok) {
    console.error(`POST /api/alerts failed: HTTP ${created.status} ${JSON.stringify(body)}`);
    await redis.quit();
    process.exit(1);
  }

  const alertId = body.data.id;
  console.log(`alert #${alertId} stored (HTTP ${created.status}); waiting for a notification...`);

  const startedAt = Date.now();
  while (Date.now() - startedAt < TIMEOUT_MS) {
    const res = await fetch(`${API}/api/notifications?limit=50`).then((r) => r.json());
    const hit = (res.data || []).find((n) => n.alert_id === alertId);
    if (hit) {
      console.log(`PASS: notification #${hit.id} for alert #${alertId} after ${Date.now() - startedAt} ms`);
      console.log(`      ${hit.symbol} ${hit.direction} ${hit.target_price} @ ${hit.trigger_price}, engine latency ${hit.latency_ms} ms`);
      await redis.quit();
      process.exit(0);
    }
    await sleep(500);
  }

  console.error(`FAIL: no notification for alert #${alertId} after ${TIMEOUT_MS} ms`);
  await redis.quit();
  process.exit(1);
}

main().catch(async (err) => {
  console.error(`smoke test error: ${err.message}`);
  process.exit(1);
});
