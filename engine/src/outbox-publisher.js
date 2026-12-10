'use strict';

/**
 * Phase 5: the outbox publisher (B3).
 *
 * Same idea as the phase 3 worker, one step earlier in the chain: claim pending
 * outbox rows with SELECT ... FOR UPDATE SKIP LOCKED, publish each one to
 * `alerts.created` keyed by symbol, then mark it published. A row is published
 * exactly once even if the API already managed to write the cache inline,
 * because `published_at` is tracked separately from `processed_at`.
 *
 * The row is committed only after Kafka acknowledged the batch, so a crash
 * before the commit means the rows are published again: at least once, which
 * every consumer here can absorb.
 */
const { Pool } = require('pg');
const config = require('./config');
const { client, ensureTopics } = require('./kafka');

const log = (message) => console.log(`${new Date().toISOString()} [outbox-publisher] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const pool = new Pool(config.postgres);

async function claim(db, limit) {
  const { rows } = await db.query(
    `select id, alert_id, payload from outbox
      where published_at is null
        and available_at <= now()
      order by id
      limit $1
      for update skip locked`,
    [limit]
  );
  return rows;
}

async function main() {
  const kafka = client('outbox-publisher');
  await ensureTopics(kafka, { log });

  const producer = kafka.producer();
  await producer.connect();

  const batch = Number(process.env.OUTBOX_BATCH || 500);
  const idleMs = Number(process.env.OUTBOX_IDLE_MS || 200);

  log(`publishing ${config.kafka.topics.created} in batches of ${batch}`);

  let published = 0;
  let lastError = null;

  for (;;) {
    const db = await pool.connect();
    let rows = [];

    try {
      await db.query('begin');
      rows = await claim(db, batch);

      if (rows.length > 0) {
        // pg hands back a json column already parsed, so the payload is either an
        // object or a string depending on the driver version. Normalise to the
        // string that goes on the topic either way.
        const messages = rows.map((row) => {
          const value = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
          return { key: JSON.parse(value).symbol, value };
        });

        await producer.send({ topic: config.kafka.topics.created, messages });

        await db.query('update outbox set published_at = now() where id = any($1::bigint[])', [rows.map((r) => r.id)]);
      }

      await db.query('commit');
      lastError = null;
    } catch (err) {
      await db.query('rollback').catch(() => {});
      if (err.message !== lastError) {
        log(`publish failed (${err.message}); will retry`);
        lastError = err.message;
      }
      rows = [];
    } finally {
      db.release();
    }

    if (rows.length > 0) {
      published += rows.length;
      log(`published ${rows.length} rows (total ${published})`);
    } else {
      await sleep(idleMs);
    }
  }
}

main().catch((err) => {
  log(`fatal: ${err.stack || err.message}`);
  process.exit(1);
});
