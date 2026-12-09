'use strict';

/**
 * The only module that knows how prices arrive and how triggers leave.
 *
 * Today both are Redis Streams. The Kafka bonus phase replaces this file with
 * two topics and leaves the matcher and the notifier untouched:
 *
 *   prices    stream  ->  prices topic, keyed by symbol (per-symbol ordering)
 *   triggers  stream  ->  alerts.triggered topic
 *
 * Everything else in the engine talks to the two methods below.
 */
class RedisStreamBroker {
  constructor({ publishClient, priceClient, triggerClient, streams, groups, consumerName, batchSize, blockMs, log, onGroupMissing }) {
    this.publishClient = publishClient;
    this.priceClient = priceClient;
    this.triggerClient = triggerClient;
    this.streams = streams;
    this.groups = groups;
    this.consumerName = consumerName;
    this.batchSize = batchSize;
    this.blockMs = blockMs;
    this.log = log || (() => {});
    // Called after a consumer group is recreated, which means Redis came back
    // empty: the cache has to be warmed from Postgres again.
    this.onGroupMissing = onGroupMissing || null;
    this.stopping = false;
  }

  async ensureGroups() {
    await this.ensureGroup(this.priceClient, this.streams.prices, this.groups.matcher);
    await this.ensureGroup(this.triggerClient, this.streams.triggers, this.groups.notifier);
  }

  async ensureGroup(client, stream, group) {
    try {
      await client.xgroup('CREATE', stream, group, '$', 'MKSTREAM');
      this.log(`created consumer group ${group} on stream ${stream}`);
    } catch (err) {
      if (!String(err.message).includes('BUSYGROUP')) throw err;
    }
  }

  /** Read prices in order and hand each one to the handler. */
  readPrices(handler) {
    return this.readLoop({
      name: 'prices',
      client: this.priceClient,
      stream: this.streams.prices,
      group: this.groups.matcher,
      handler,
    });
  }

  /** Read decided triggers and hand each one to the handler. */
  readTriggers(handler) {
    return this.readLoop({
      name: 'triggers',
      client: this.triggerClient,
      stream: this.streams.triggers,
      group: this.groups.notifier,
      handler,
    });
  }

  /**
   * XREADGROUP -> handler -> XACK. A message is acknowledged only after the
   * handler finished, so a crash mid-processing leaves it pending rather than
   * silently dropping it.
   */
  async readLoop({ name, client, stream, group, handler }) {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    while (!this.stopping) {
      let rows;
      try {
        rows = await client.xreadgroup(
          'GROUP', group, this.consumerName,
          'COUNT', this.batchSize,
          'BLOCK', this.blockMs,
          'STREAMS', stream, '>'
        );
      } catch (err) {
        if (this.stopping) break;

        const message = String(err.message || '');

        // Redis was restarted without persistence: the stream and its consumer
        // groups are gone. Recreate the group and reload the cache from Postgres,
        // otherwise the engine would sit here failing forever.
        if (message.includes('NOGROUP')) {
          this.log(`${name}: consumer group missing (Redis restarted?), recreating it and re-warming the cache`);
          try {
            await this.ensureGroup(client, stream, group);
            if (this.onGroupMissing) await this.onGroupMissing();
          } catch (inner) {
            this.log(`${name}: could not recreate the group yet (${inner.message}); retrying in 1s`);
          }
          continue;
        }

        this.log(`${name}: read failed (${message}); retrying in 1s`);
        await sleep(1000);
        continue;
      }

      if (!rows) continue;

      for (const [, entries] of rows) {
        for (const [id, fields] of entries) {
          try {
            await handler(id, fields);
            await client.xack(stream, group, id);
          } catch (err) {
            this.log(`${name}: failed to handle ${id}: ${err.message}`);
            await sleep(200);
          }
        }
      }
    }
  }

  async publishTrigger(trigger) {
    await this.publishClient.xadd(
      this.streams.triggers,
      '*',
      'alert_id', String(trigger.alertId),
      'user_id', String(trigger.userId),
      'symbol', trigger.symbol,
      'direction', trigger.direction,
      'target_price', String(trigger.targetPrice),
      'price', String(trigger.price),
      'ts', String(trigger.ts)
    );
  }

  stop() {
    this.stopping = true;
  }
}

module.exports = { RedisStreamBroker };
