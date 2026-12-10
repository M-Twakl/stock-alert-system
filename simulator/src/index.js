'use strict';

const Redis = require('ioredis');
const { Kafka, logLevel } = require('kafkajs');
const { buildUniverse } = require('./symbols');

const config = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT || 6379),
  password: process.env.REDIS_PASSWORD || undefined,
  stream: process.env.PRICE_STREAM || 'prices',
  rate: Number(process.env.PRICE_RATE || 2000),          // prices per second
  symbolCount: Number(process.env.SYMBOL_COUNT || 5000),
  tickMs: Number(process.env.SIMULATOR_TICK_MS || 100),
  maxLen: Number(process.env.PRICE_STREAM_MAXLEN || 200000),
  seed: Number(process.env.SIMULATOR_SEED || 20260101),
  // Phase 5: 'redis' keeps the Redis Stream of phases 1-4, 'kafka' produces the
  // same prices to the prices topic, keyed by symbol so one symbol always lands
  // on one partition and keeps its order.
  broker: process.env.BROKER || 'redis',
  kafkaBrokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(',').map((b) => b.trim()),
  kafkaTopic: process.env.KAFKA_PRICES_TOPIC || 'prices',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) => console.log(`${new Date().toISOString()} [simulator] ${message}`);

// Box-Muller, so the walk looks like a price and not like a coin flip.
function gaussian() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function walk(entry) {
  const next = entry.price * (1 + entry.volatility * gaussian());
  entry.price = Number(Math.min(100000, Math.max(1, next)).toFixed(2));
  return entry.price;
}

async function main() {
  const universe = buildUniverse(config.symbolCount, config.seed);
  const perTick = Math.max(1, Math.round((config.rate * config.tickMs) / 1000));

  log(`${universe.length} symbols, target ${config.rate} prices/sec (${perTick} per ${config.tickMs} ms tick)`);
  log(`stream ${config.stream} on redis://${config.host}:${config.port}`);

  const redis = new Redis({
    host: config.host,
    port: config.port,
    password: config.password,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 200, 2000),
    connectionName: 'simulator',
  });

  redis.on('error', (err) => console.error(`[redis] ${err.message}`));

  let running = true;
  process.on('SIGTERM', () => { running = false; });
  process.on('SIGINT', () => { running = false; });

  let producer = null;
  if (config.broker === 'kafka') {
    const kafka = new Kafka({ clientId: 'stock-alert-simulator', brokers: config.kafkaBrokers, logLevel: logLevel.NOTHING });
    producer = kafka.producer({ allowAutoTopicCreation: true });
    await producer.connect();
    log(`producing to kafka topic ${config.kafkaTopic} on ${config.kafkaBrokers.join(',')} (keyed by symbol)`);
  }

  let emitted = 0;
  let windowStart = Date.now();
  let nextTick = Date.now();

  while (running) {
    const now = Date.now();
    if (now < nextTick) {
      await sleep(nextTick - now);
    }
    nextTick += config.tickMs;
    if (nextTick < Date.now() - 1000) nextTick = Date.now() + config.tickMs;

    const batchTs = Date.now();
    const pipeline = redis.pipeline();
    const messages = [];

    for (let i = 0; i < perTick; i += 1) {
      const entry = universe[(Math.random() * universe.length) | 0];
      const price = walk(entry).toFixed(2);

      if (producer) {
        messages.push({ key: entry.symbol, value: JSON.stringify({ symbol: entry.symbol, price: Number(price), ts: batchTs }) });
      } else {
        pipeline.xadd(
          config.stream,
          'MAXLEN', '~', config.maxLen,
          '*',
          'symbol', entry.symbol,
          'price', price,
          'ts', String(batchTs)
        );
      }

      // The dashboard and the demo scripts read the last price from Redis in
      // both modes, so this stays.
      pipeline.set(`price:${entry.symbol}`, price);
    }

    try {
      if (producer) {
        await producer.send({ topic: config.kafkaTopic, messages });
      }
      await pipeline.exec();
      emitted += perTick;
    } catch (err) {
      log(`publish failed (${err.message}); retrying in 1s`);
      await sleep(1000);
    }

    const elapsed = Date.now() - windowStart;
    if (elapsed >= 5000) {
      log(`emitted ${Math.round((emitted * 1000) / elapsed)} prices/sec over the last ${(elapsed / 1000).toFixed(0)}s`);
      emitted = 0;
      windowStart = Date.now();
    }
  }

  log('stopping');
  await redis.quit();
}

main().catch((err) => {
  log(`fatal: ${err.stack || err.message}`);
  process.exit(1);
});
