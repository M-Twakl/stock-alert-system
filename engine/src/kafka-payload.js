'use strict';

/**
 * Phase 5: the two message shapes that cross a topic boundary, kept apart from
 * the broker client so they can be tested without a running Kafka.
 *
 * Both are deliberately plain: a JSON object with the fields the next service
 * needs, nothing else. No kafkajs import here, so `node --test` can load it.
 */

/**
 * What the notification service needs to deliver an alert. Mirrors the trigger
 * shape the Redis Stream carried in phases 1-4, so notify() is unchanged.
 */
function triggerFromPayload(payload) {
  return {
    alertId: Number(payload.alert_id),
    userId: Number(payload.user_id),
    symbol: String(payload.symbol),
    direction: String(payload.direction),
    targetPrice: Number(payload.target_price),
    triggerPrice: Number(payload.price),
    priceTsMs: Number(payload.ts),
  };
}

/**
 * What goes on the dead letter topic: the original coordinates plus the error,
 * so a person can replay it. The payload is kept as a string, not re-parsed,
 * because a message that failed to parse has to arrive at the DLQ unchanged.
 */
function deadLetterEnvelope({ topic, partition, offset, key, value, error, now }) {
  return {
    failed_at: new Date(now || Date.now()).toISOString(),
    source_topic: topic,
    source_partition: partition,
    source_offset: String(offset),
    error: String(error && error.message ? error.message : error).slice(0, 500),
    payload: value === null || value === undefined ? null : value.toString(),
    key: key === null || key === undefined ? null : key.toString(),
  };
}

/**
 * One alert row as the cache writer needs it. The outbox stores exactly this.
 */
function cacheEntryFromPayload(payload) {
  return {
    id: Number(payload.id),
    user_id: Number(payload.user_id),
    symbol: String(payload.symbol),
    target_price: Number(payload.target_price),
    direction: String(payload.direction),
  };
}

module.exports = { triggerFromPayload, deadLetterEnvelope, cacheEntryFromPayload };
