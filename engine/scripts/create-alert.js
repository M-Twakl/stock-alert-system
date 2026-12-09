'use strict';

/**
 * Create alerts through the API and show what landed in Postgres.
 * Built for the demo: works the same on Windows, macOS and Linux because it
 * runs inside the engine container, where Node is already installed.
 *
 *   docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above
 *   docker compose exec engine node scripts/create-alert.js --symbol AAPL --target 190 --direction above --times 2
 */

const { Pool } = require('pg');

const API = process.env.API_BASE || 'http://api:8000';

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1 || index + 1 >= process.argv.length) return fallback;
  return process.argv[index + 1];
}

async function main() {
  const symbol = (arg('symbol', 'AAPL') || '').toUpperCase();
  const direction = arg('direction', 'above');
  const user = Number(arg('user', 1001));
  const times = Math.max(1, Number(arg('times', 1)));
  const target = Number(arg('target', NaN));

  if (!Number.isFinite(target) || target <= 0) {
    console.error('Pass a target price, for example: --target 190.5');
    process.exit(2);
  }

  const payload = { user_id: user, symbol, target_price: target, direction };

  for (let i = 0; i < times; i += 1) {
    const response = await fetch(`${API}/api/alerts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });

    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      console.log(`request ${i + 1}/${times}: HTTP ${response.status} - alert #${body.data.id} created`);
    } else {
      console.log(`request ${i + 1}/${times}: HTTP ${response.status} - ${body.error || body.message || 'failed'}`);
      if (body.detail) console.log(`            detail: ${body.detail}`);
    }
  }

  const pool = new Pool({
    host: process.env.DB_HOST || 'postgres',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_DATABASE || 'stock_alerts',
    user: process.env.DB_USERNAME || 'stock',
    password: process.env.DB_PASSWORD || 'stock',
  });

  const { rows } = await pool.query(
    `select id, symbol, target_price::float8 as target_price, direction, status
       from alerts
      where symbol = $1 and direction = $2 and target_price = $3
      order by id`,
    [symbol, direction, target]
  );

  console.log('');
  console.log(`alerts for ${symbol} ${direction} ${target} in Postgres: ${rows.length}`);
  for (const row of rows) {
    console.log(`  #${row.id}  ${row.symbol}  ${row.direction}  ${row.target_price}  ${row.status}`);
  }

  await pool.end();
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
