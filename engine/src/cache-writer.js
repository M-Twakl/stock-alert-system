'use strict';

/**
 * Phase 5: the cache writer (B3).
 *
 * The API still writes its alert and an outbox row in one transaction. On this
 * branch the outbox publisher puts each row on `alerts.created`, and this
 * process is the consumer that writes it into Redis. So the cache is fed from
 * the topic, and the topic is fed from the outbox: one durable path, no dual
 * write that can disagree.
 *
 * Writing a member twice is harmless (ZADD on the same id and score is a no-op),
 * so at-least-once delivery is fine here.
 */
const { Pool } = require('pg');
const { client, ensureTopics, sendToDeadLetter } = require('./kafka');
const config = require('./config');
const { createClient } = require('./redis');
const { SortedSetCache } = require('./cache/sorted');

const log = (message) => console.log(`${new Date().toISOString()} [cache-writer] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const kafka = client('cache-writer');
  await ensureTopics(kafka, { log });

  const redis = createClient('cache-writer');
  const pool = new Pool(config.postgres);
  const cache = new SortedSetCache(redis);
  const consumer = kafka.consumer({ groupId: config.kafka.groups.cacheWriter });
  const producer = kafka.producer();

  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: config.kafka.topics.created, fromBeginning: false });
  log(`consuming ${config.kafka.topics.created} as group ${config.kafka.groups.cacheWriter}`);

  let written = 0;

  await consumer.run({
    partitionsConsumedConcurrently: config.kafka.consumedConcurrently,
    eachMessage: async ({ topic, partition, message }) => {
      let payload;
      try {
        payload = JSON.parse(message.value.toString());
      } catch (err) {
        await sendToDeadLetter(producer, { topic, partition, offset: message.offset, key: message.key, value: message.value, error: err });
        log(`unreadable message ${partition}/${message.offset} sent to ${config.kafka.topics.dlq}`);
        return;
      }

      let lastError = null;

      for (let attempt = 1; attempt <= config.kafka.maxAttempts; attempt += 1) {
        try {
          await cache.warmUp([payload]);

          // The cache has it, so the outbox row is done. Written here, not in the
          // API, so "pending" means "not in the cache yet" in both broker modes.
          await pool.query('update outbox set processed_at = now() where alert_id = $1 and processed_at is null', [payload.id]);

          written += 1;
          if (written % 1000 === 0) log(`cached ${written} alerts so far`);
          return;
        } catch (err) {
          lastError = err;
          log(`alert ${payload.id} attempt ${attempt}/${config.kafka.maxAttempts} failed: ${err.message}`);
          await sleep(200 * attempt);
        }
      }

      await sendToDeadLetter(producer, { topic, partition, offset: message.offset, key: message.key, value: message.value, error: lastError });
      log(`alert ${payload.id} sent to ${config.kafka.topics.dlq}`);
    },
  });
}

main().catch((err) => {
  log(`fatal: ${err.stack || err.message}`);
  process.exit(1);
});
