'use strict';

/**
 * Phase 5: the notification service.
 *
 * The engine no longer writes notifications itself. It publishes to
 * `alerts.triggered`, and this process consumes that topic and writes the row.
 * Matching and delivery are now separate deployments, which is the point of B2.
 *
 * Delivery is at least once: KafkaJS commits an offset only after eachMessage
 * resolves, so a crash between the database write and the commit replays the
 * message. That is safe because claiming the alert is a conditional update (T3),
 * so a replay changes no rows and writes no second notification.
 *
 * A message that keeps failing goes to `alerts.dlq` with its original topic,
 * partition and offset, instead of blocking the partition forever.
 */
const { client, ensureTopics, sendToDeadLetter } = require('./kafka');
const { triggerFromPayload } = require('./kafka-payload');
const config = require('./config');
const { notify } = require('./notifier');

const log = (message) => console.log(`${new Date().toISOString()} [notifier] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const kafka = client('notifier');
  await ensureTopics(kafka, { log });

  const consumer = kafka.consumer({ groupId: config.kafka.groups.notifier });
  const producer = kafka.producer();

  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: config.kafka.topics.triggers, fromBeginning: false });
  log(`consuming ${config.kafka.topics.triggers} as group ${config.kafka.groups.notifier}`);

  let notified = 0;
  let skipped = 0;
  let deadLettered = 0;

  await consumer.run({
    partitionsConsumedConcurrently: config.kafka.consumedConcurrently,
    eachMessage: async ({ topic, partition, message }) => {
      let payload;
      try {
        payload = JSON.parse(message.value.toString());
      } catch (err) {
        await sendToDeadLetter(producer, { topic, partition, offset: message.offset, key: message.key, value: message.value, error: err });
        deadLettered += 1;
        log(`unreadable message ${partition}/${message.offset} sent to ${config.kafka.topics.dlq}`);
        return;
      }

      const trigger = triggerFromPayload(payload);
      let lastError = null;

      for (let attempt = 1; attempt <= config.kafka.maxAttempts; attempt += 1) {
        try {
          const result = await notify(trigger);

          if (result.notified) {
            notified += 1;
            log(`notified user ${trigger.userId}: ${trigger.symbol} ${trigger.direction} ${trigger.targetPrice} @ ${trigger.triggerPrice} (${result.latencyMs} ms) [${notified} sent, ${skipped} skipped]`);
          } else {
            skipped += 1;
            log(`skipped alert ${trigger.alertId}: ${result.reason} [${notified} sent, ${skipped} skipped]`);
          }

          return;
        } catch (err) {
          lastError = err;
          log(`alert ${trigger.alertId} attempt ${attempt}/${config.kafka.maxAttempts} failed: ${err.message}`);
          await sleep(200 * attempt);
        }
      }

      await sendToDeadLetter(producer, { topic, partition, offset: message.offset, key: message.key, value: message.value, error: lastError });
      deadLettered += 1;
      log(`alert ${trigger.alertId} sent to ${config.kafka.topics.dlq} after ${config.kafka.maxAttempts} attempts [${deadLettered} dead-lettered]`);
    },
  });
}

main().catch((err) => {
  log(`fatal: ${err.stack || err.message}`);
  process.exit(1);
});
