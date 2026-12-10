'use strict';

/**
 * Phase 5: publishes consumer lag into the same Redis Hash the dashboard
 * already reads, so the dashboard can show how far each consumer group is
 * behind without the PHP side needing a Kafka client.
 *
 * Fields written into engine:stats:
 *   broker              "kafka" so the dashboard knows which mode it is in
 *   lag_engine          messages waiting for the matching engine
 *   lag_notifier        messages waiting for the notification service
 *   lag_cache_writer    messages waiting for the cache writer
 *   partitions_engine   how many partitions the engine group is reading
 */
const { consumerLag } = require('./kafka');
const config = require('./config');

class LagReporter {
  constructor({ kafka, redis, consumer, intervalMs }) {
    this.kafka = kafka;
    this.redis = redis;
    this.consumer = consumer || 'engine';
    this.intervalMs = intervalMs || 5000;
    this.timer = null;
    this.groups = [config.kafka.groups.engine, config.kafka.groups.notifier, config.kafka.groups.cacheWriter];
  }

  start() {
    this.timer = setInterval(() => this.flush(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async flush() {
    try {
      const report = await consumerLag(this.kafka, this.groups);
      const engine = report[config.kafka.groups.engine] || { total: 0, topics: {} };
      const notifier = report[config.kafka.groups.notifier] || { total: 0 };
      const cacheWriter = report[config.kafka.groups.cacheWriter] || { total: 0 };

      const prices = engine.topics[config.kafka.topics.prices];
      const partitions = prices ? prices.partitions.length : 0;

      const payload = {
        broker: 'kafka',
        lag_engine: engine.total,
        lag_notifier: notifier.total,
        lag_cache_writer: cacheWriter.total,
        partitions_engine: partitions,
      };

      // These are facts about the consumer group, not about this instance: every
      // instance reads the same numbers. They go into the per-instance hash so the
      // dashboard can see them, and the API takes the maximum rather than adding
      // them up, which would double them with two engines.
      await this.redis.hset('engine:lag', payload);
      await this.redis.hset('engine:stats', payload);
    } catch (err) {
      // A lag number that cannot be read is not worth crashing the engine over.
    }
  }
}

module.exports = { LagReporter };
