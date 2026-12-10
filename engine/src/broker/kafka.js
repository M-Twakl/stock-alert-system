'use strict';

const config = require('../config');

/**
 * Phase 5: the same interface as the Redis Stream broker, backed by Kafka.
 *
 *   prices            topic, 12 partitions, keyed by symbol  -> engine consumer group
 *   alerts.triggered  topic                                  -> notification service
 *
 * The rest of the engine cannot tell the difference: it hands a flat
 * [key, value, key, value] field list to the same handler, which is what the
 * price and trigger parsers already expect.
 */
class KafkaBroker {
  constructor({ kafka, producer, consumer, topics, group, log }) {
    this.kafka = kafka;
    this.producer = producer;
    this.consumer = consumer;
    this.topics = topics;
    this.group = group;
    this.log = log || (() => {});
    this.stopping = false;
  }

  async ensureGroups() {
    await this.producer.connect();
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: this.topics.prices, fromBeginning: false });
    this.log(`consuming topic ${this.topics.prices} as group ${this.group}`);
  }

  /** Kafka reads in a push loop; this returns when the consumer stops. */
  readPrices(handler) {
    return this.consumer.run({
      partitionsConsumedConcurrently: config.kafka.consumedConcurrently,
      eachMessage: async ({ topic, partition, message }) => {
        let payload;
        try {
          payload = JSON.parse(message.value.toString());
        } catch (err) {
          this.log(`prices: unreadable message at ${topic}/${partition}/${message.offset}: ${err.message}`);
          return; // commit it: a message we cannot parse will never parse
        }

        // Hand over both shapes: the field pairs the handler has always taken,
        // and the object we just parsed, so the engine does not parse it again.
        const fields = ['symbol', payload.symbol, 'price', String(payload.price), 'ts', String(payload.ts)];
        await handler(message.offset, fields, payload);
      },
    });
  }

  /** Triggers leave on their own topic; a separate service consumes them. */
  async publishTrigger(trigger) {
    await this.producer.send({
      topic: this.topics.triggers,
      messages: [{
        key: trigger.symbol,
        value: JSON.stringify({
          alert_id: trigger.alertId,
          user_id: trigger.userId,
          symbol: trigger.symbol,
          direction: trigger.direction,
          target_price: trigger.targetPrice,
          price: trigger.price,
          ts: trigger.ts,
        }),
      }],
    });
  }

  async stop() {
    this.stopping = true;
    try {
      await this.consumer.disconnect();
      await this.producer.disconnect();
    } catch {
      // shutting down anyway
    }
  }
}

module.exports = { KafkaBroker };
