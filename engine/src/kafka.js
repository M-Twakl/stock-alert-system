'use strict';

/**
 * Phase 5: the Kafka plumbing, in one place.
 *
 * Three processes talk to the broker: the engine (prices in, triggers out), the
 * notification service (triggers in), and the outbox publisher plus the cache
 * writer (alerts.created). They all build their clients here so the retry and
 * logging settings cannot drift apart.
 */
const { Kafka, logLevel } = require('kafkajs');
const config = require('./config');
const { deadLetterEnvelope } = require('./kafka-payload');

function client(role) {
  return new Kafka({
    clientId: `${config.kafka.clientId}-${role}`,
    brokers: config.kafka.brokers,
    logLevel: logLevel.NOTHING,
    connectionTimeout: 5000,
    retry: { retries: 20, initialRetryTime: 300, maxRetryTime: 5000 },
  });
}

/**
 * Create the topics if they are missing. The prices topic gets the partition
 * count the brief asks for; everything else gets one, because ordering only
 * matters per symbol on the price feed.
 */
async function ensureTopics(kafka, { log = () => {} } = {}) {
  const admin = kafka.admin();
  await admin.connect();

  try {
    const existing = await admin.listTopics();
    const wanted = [
      { topic: config.kafka.topics.prices, numPartitions: config.kafka.pricesPartitions },
      { topic: config.kafka.topics.triggers, numPartitions: config.kafka.pricesPartitions },
      { topic: config.kafka.topics.created, numPartitions: config.kafka.pricesPartitions },
      { topic: config.kafka.topics.dlq, numPartitions: 1 },
    ];

    const missing = wanted.filter((t) => !existing.includes(t.topic));
    if (missing.length > 0) {
      await admin.createTopics({ topics: missing, waitForLeaders: true });
      log(`created topics: ${missing.map((t) => `${t.topic}(${t.numPartitions})`).join(', ')}`);
    }
  } finally {
    await admin.disconnect();
  }
}

/**
 * A message that keeps failing goes here instead of blocking its partition.
 * The original topic, partition, offset and key are kept, so a human can replay it.
 */
async function sendToDeadLetter(producer, { topic, partition, offset, key, value, error }) {
  await producer.send({
    topic: config.kafka.topics.dlq,
    messages: [{
      key: key === null || key === undefined ? null : String(key),
      value: JSON.stringify(deadLetterEnvelope({ topic, partition, offset, key, value, error })),
    }],
  });
}

/**
 * Consumer lag per group and topic: how many messages are waiting. This is the
 * number to watch instead of guessing, and it is what the T2 failure looked like
 * from the outside: a queue growing while prices keep arriving.
 */
async function consumerLag(kafka, groups) {
  const admin = kafka.admin();
  await admin.connect();

  try {
    const topics = [config.kafka.topics.prices, config.kafka.topics.triggers, config.kafka.topics.created];
    const latest = {};

    for (const topic of topics) {
      latest[topic] = await admin.fetchTopicOffsets(topic);
    }

    const report = {};

    for (const groupId of groups) {
      report[groupId] = { total: 0, topics: {} };

      for (const topic of topics) {
        let committed = [];
        try {
          committed = await admin.fetchOffsets({ groupId, topics: [topic] });
        } catch {
          committed = [];
        }

        // A group only has offsets for the topics it actually reads. Without this
        // check every group would appear to be behind on every topic, which is
        // exactly the number this script exists to report honestly.
        const hasOffsets = committed.some((entry) => (entry.partitions || []).some((p) => p.offset !== '-1'));
        if (!hasOffsets) continue;

        const perPartition = committed.flatMap((entry) => entry.partitions || []).map((p) => {
          const head = latest[topic].find((l) => l.partition === p.partition);
          const headOffset = head ? Number(head.offset) : 0;
          const committedOffset = p.offset === '-1' ? 0 : Number(p.offset);
          return { partition: p.partition, committed: committedOffset, head: headOffset, lag: Math.max(0, headOffset - committedOffset) };
        });

        const lag = perPartition.reduce((sum, p) => sum + p.lag, 0);
        report[groupId].topics[topic] = { lag, partitions: perPartition };
        report[groupId].total += lag;
      }
    }

    return report;
  } finally {
    await admin.disconnect();
  }
}

module.exports = { client, ensureTopics, sendToDeadLetter, consumerLag };
