'use strict';

/**
 * Phase 5: consumer lag, the number that tells you the engine is falling behind
 * before a user notices. Same shape as the T2 failure, seen from the outside.
 *
 *   docker compose exec engine node scripts/kafka-lag.js
 */
const { client, consumerLag } = require('../src/kafka');
const config = require('../src/config');

async function main() {
  const kafka = client('lag');
  const groups = [config.kafka.groups.engine, config.kafka.groups.notifier, config.kafka.groups.cacheWriter];
  const report = await consumerLag(kafka, groups);

  console.log('consumer lag (messages waiting)');
  console.log('');

  for (const [group, data] of Object.entries(report)) {
    console.log(`${group.padEnd(14)} total ${String(data.total).padStart(8)}`);
    for (const [topic, info] of Object.entries(data.topics)) {
      if (info.partitions.length === 0) continue;
      const partitions = info.partitions.map((p) => `${p.partition}:${p.lag}`).join(' ');
      console.log(`  ${topic.padEnd(20)} ${String(info.lag).padStart(8)}   per partition  ${partitions}`);
    }
    console.log('');
  }
}

main().catch((err) => {
  console.error(`lag check failed: ${err.message}`);
  process.exit(1);
});
