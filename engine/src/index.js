'use strict';

const config = require('./config');
const { createClient } = require('./redis');
const db = require('./db');
const { SortedSetCache } = require('./cache/sorted');
const { RedisStreamBroker } = require('./broker');
const { KafkaBroker } = require('./broker/kafka');
const { client: kafkaClient, ensureTopics } = require('./kafka');
const { matchPrice, parsePriceMessage } = require('./matcher');
const { notify, parseTrigger } = require('./notifier');
const { EngineStats } = require('./stats');
const { LagReporter } = require('./lag-reporter');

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

/**
 * The Kafka flavour of the broker: the engine joins the `engine` consumer group
 * on the prices topic. Start a second copy of this container and Kafka splits
 * the twelve partitions between them; kill one and the other picks its
 * partitions up. That is the phase 5 acceptance test.
 */
async function kafkaBroker(cache) {
  const kafka = kafkaClient('engine');
  await ensureTopics(kafka, { log });

  return new KafkaBroker({
    kafka,
    producer: kafka.producer({ allowAutoTopicCreation: true }),
    consumer: kafka.consumer({ groupId: config.kafka.groups.engine }),
    topics: config.kafka.topics,
    group: config.kafka.groups.engine,
    log,
    onAssigned: () => warmUp(cache),
  });
}

async function main() {
  log(`starting the ${config.implementation} engine as consumer ${config.consumer}`);

  await db.waitForSchema();

  const cmdRedis = createClient('cmd');
  const priceRedis = createClient('prices');
  const triggerRedis = createClient('triggers');

  const cache = new SortedSetCache(cmdRedis);

  // Phase 5: the same engine, either broker. With Kafka the triggers go to a
  // topic and a separate notification service consumes them, so this process
  // does not read them at all.
  const broker = config.broker === 'kafka'
    ? await kafkaBroker(cache)
    : new RedisStreamBroker({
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
    slots: config.broker === 'kafka' ? config.kafka.consumedConcurrently : 1,
  });

  await warmUp(cache);
  await broker.ensureGroups();
  stats.start();

  // Phase 5: publish consumer lag into the hash the dashboard already reads, so
  // "how far behind is the engine" is on screen instead of in a log file.
  let lagReporter = null;
  if (config.broker === 'kafka') {
    lagReporter = new LagReporter({ kafka: kafkaClient('engine-lag'), redis: cmdRedis, consumer: config.consumer, intervalMs: 5000 });
    lagReporter.start();
  }

  const priceLoop = broker.readPrices(async (id, fields, parsed) => {
    const startedAt = process.hrtime.bigint();

    // Kafka already parsed the JSON, so use that object instead of parsing the
    // field pairs back into the same thing.
    const price = parsed
      ? { id, symbol: parsed.symbol, price: Number(parsed.price), ts: Number(parsed.ts) }
      : parsePriceMessage(id, fields);

    stats.countPrice();
    stats.observeLag(price.ts);

    const published = await matchPrice(price, { cache, broker, stats });
    if (published > 0) stats.countPublished(published);

    stats.addBusy(Number(process.hrtime.bigint() - startedAt) / 1e6);
  });

  const triggerLoop = config.broker === 'kafka' ? null : broker.readTriggers(async (id, fields) => {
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
    if (lagReporter) lagReporter.stop();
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

  await Promise.all(triggerLoop ? [priceLoop, triggerLoop] : [priceLoop]);
}

main().catch((err) => {
  log(`fatal: ${err.stack || err.message}`);
  process.exit(1);
});
