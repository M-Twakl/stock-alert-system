'use strict';

const config = require('./config');
const { createClient } = require('./redis');
const db = require('./db');
const { SortedSetCache } = require('./cache/sorted');
const { RedisStreamBroker } = require('./broker');
const { matchPrice, parsePriceMessage } = require('./matcher');
const { notify, parseTrigger } = require('./notifier');
const { EngineStats } = require('./stats');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) => console.log(`${new Date().toISOString()} [engine] ${message}`);

async function warmUp(cache) {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const alerts = await db.loadActiveAlerts();
      const written = await cache.warmUp(alerts);
      log(`cache warm-up: ${written} active alerts loaded from Postgres into Redis`);
      return written;
    } catch (err) {
      log(`cache warm-up failed (${err.message}); retrying in 2s`);
      await sleep(2000);
    }
  }
  throw new Error('cache warm-up gave up');
}

async function main() {
  log(`starting the ${config.implementation} engine as consumer ${config.consumer}`);

  await db.waitForSchema();

  const cmdRedis = createClient('cmd');
  const priceRedis = createClient('prices');
  const triggerRedis = createClient('triggers');

  const cache = new SortedSetCache(cmdRedis);
  const broker = new RedisStreamBroker({
    publishClient: cmdRedis,
    priceClient: priceRedis,
    triggerClient: triggerRedis,
    streams: config.streams,
    groups: config.groups,
    consumerName: config.consumer,
    batchSize: config.batchSize,
    blockMs: config.blockMs,
    log,
    onGroupMissing: async () => warmUp(cache),
  });

  const stats = new EngineStats({
    redis: cmdRedis,
    implementation: config.implementation,
    consumer: config.consumer,
    intervalMs: config.statsIntervalMs,
  });

  await warmUp(cache);
  await broker.ensureGroups();
  stats.start();

  const priceLoop = broker.readPrices(async (id, fields) => {
    const startedAt = process.hrtime.bigint();
    const price = parsePriceMessage(id, fields);

    stats.countPrice();
    stats.observeLag(price.ts);

    const published = await matchPrice(price, { cache, broker, stats });
    if (published > 0) stats.countPublished(published);

    stats.addBusy(Number(process.hrtime.bigint() - startedAt) / 1e6);
  });

  const triggerLoop = broker.readTriggers(async (id, fields) => {
    const trigger = parseTrigger(fields);
    const result = await notify(trigger);
    if (result.notified) {
      log(`notified user ${trigger.userId}: ${trigger.symbol} ${trigger.direction} ${trigger.targetPrice} @ ${trigger.triggerPrice} (${result.latencyMs} ms)`);
    } else {
      log(`skipped trigger for alert ${trigger.alertId}: ${result.reason}`);
    }
  });

  const shutdown = async (signal) => {
    log(`received ${signal}, shutting down`);
    broker.stop();
    stats.stop();
    try {
      await Promise.all([priceRedis.quit(), triggerRedis.quit(), cmdRedis.quit()]);
      await db.close();
    } catch {
      // shutting down anyway
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  await Promise.all([priceLoop, triggerLoop]);
}

main().catch((err) => {
  log(`fatal: ${err.stack || err.message}`);
  process.exit(1);
});
