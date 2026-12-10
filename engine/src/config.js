'use strict';

const os = require('node:os');

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const config = {
  // Which implementation this checkout is. Each phase lives on its own git
  // branch, so this is a label for the dashboard, not a runtime switch.
  implementation: 'fixed',

  redis: {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: int('REDIS_PORT', 6379),
    password: process.env.REDIS_PASSWORD || undefined,
    db: int('REDIS_DB', 0),
  },

  postgres: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: int('DB_PORT', 5432),
    database: process.env.DB_DATABASE || 'stock_alerts',
    user: process.env.DB_USERNAME || 'stock',
    password: process.env.DB_PASSWORD || 'stock',
    max: int('DB_POOL_MAX', 10),
  },

  streams: {
    prices: process.env.PRICE_STREAM || 'prices',
    triggers: process.env.TRIGGER_STREAM || 'triggers',
  },

  groups: {
    matcher: process.env.MATCHER_GROUP || 'engine',
    notifier: process.env.NOTIFIER_GROUP || 'notifier',
  },

  consumer: process.env.CONSUMER_NAME || `${os.hostname()}-${process.pid}`,

  batchSize: int('ENGINE_BATCH_SIZE', 200),
  blockMs: int('ENGINE_BLOCK_MS', 1000),
  statsIntervalMs: int('ENGINE_STATS_INTERVAL_MS', 1000),
};

module.exports = config;
