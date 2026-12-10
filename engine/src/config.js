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

  // Where prices come from and where triggers go: the Redis Streams of phases
  // 1-4, or Kafka on this branch. Both brokers implement the same interface.
  broker: process.env.BROKER || 'redis',

  kafka: {
    brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(',').map((b) => b.trim()),
    clientId: process.env.KAFKA_CLIENT_ID || 'stock-alert',
    pricesPartitions: int('KAFKA_PRICES_PARTITIONS', 12),
    // How many partitions one consumer instance processes at the same time.
    // Messages inside a partition are still handled in order, which is what
    // keying by symbol buys us; this only stops one instance from draining the
    // partitions one after another when it owns several.
    consumedConcurrently: int('KAFKA_CONSUMED_CONCURRENTLY', 6),
    maxAttempts: int('KAFKA_MAX_ATTEMPTS', 3),
    topics: {
      prices: process.env.KAFKA_PRICES_TOPIC || 'prices',
      triggers: process.env.KAFKA_TRIGGERS_TOPIC || 'alerts.triggered',
      created: process.env.KAFKA_CREATED_TOPIC || 'alerts.created',
      dlq: process.env.KAFKA_DLQ_TOPIC || 'alerts.dlq',
    },
    groups: {
      engine: process.env.KAFKA_ENGINE_GROUP || 'engine',
      notifier: process.env.KAFKA_NOTIFIER_GROUP || 'notifier',
      cacheWriter: process.env.KAFKA_CACHE_WRITER_GROUP || 'cache-writer',
    },
  },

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
