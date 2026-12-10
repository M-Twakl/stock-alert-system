'use strict';

/**
 * Phase 5: the scripts that push prices and triggers should not care which
 * transport is running. On the Redis branches they XADD; on phase-5-kafka they
 * produce to the same topic the engine reads. One helper, so the load test, the
 * latency run and the trigger replay work unchanged on every branch.
 */
const config = require('../../src/config');

let kafkaProducer = null;

async function producer() {
  if (kafkaProducer) return kafkaProducer;

  const { client, ensureTopics } = require('../../src/kafka');
  const kafka = client('script');
  await ensureTopics(kafka);

  kafkaProducer = kafka.producer({ allowAutoTopicCreation: true });
  await kafkaProducer.connect();

  return kafkaProducer;
}

/** One price for one symbol, on whichever transport this process is configured for. */
async function publishPrice(redis, symbol, price, ts = Date.now()) {
  if (config.broker === 'kafka') {
    const p = await producer();
    await p.send({
      topic: config.kafka.topics.prices,
      messages: [{ key: symbol, value: JSON.stringify({ symbol, price: Number(price), ts }) }],
    });
    return;
  }

  await redis.xadd(
    process.env.PRICE_STREAM || 'prices',
    'MAXLEN', '~', 200000,
    '*',
    'symbol', symbol,
    'price', String(price),
    'ts', String(ts)
  );
}

/**
 * One trigger event. `fields` uses the stream field names (alert_id, user_id,
 * symbol, direction, target_price, price, ts) so the Kafka message carries the
 * same shape the engine publishes.
 */
async function publishTrigger(redis, fields) {
  if (config.broker === 'kafka') {
    const p = await producer();
    await p.send({
      topic: config.kafka.topics.triggers,
      messages: [{ key: fields.symbol, value: JSON.stringify(fields) }],
    });
    return;
  }

  const args = [];
  for (const [key, value] of Object.entries(fields)) {
    args.push(key, String(value));
  }

  await redis.xadd(process.env.TRIGGER_STREAM || 'triggers', '*', ...args);
}

/** Close the Kafka producer if one was opened, so the script can exit. */
async function closePublisher() {
  if (!kafkaProducer) return;
  const producer = kafkaProducer;
  kafkaProducer = null;
  await producer.disconnect();
}

module.exports = { publishPrice, publishTrigger, closePublisher };
