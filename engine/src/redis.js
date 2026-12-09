'use strict';

const Redis = require('ioredis');
const config = require('./config');

/**
 * One connection per blocking reader, because a Redis connection that is
 * blocked inside XREADGROUP cannot serve anything else.
 *
 * maxRetriesPerRequest is 1 so a command fails fast while Redis is down
 * instead of queueing forever; the read loops catch the error, wait, and
 * try again. That is what keeps the engine alive through the T1 demo.
 */
function createClient(role) {
  const client = new Redis({
    host: config.redis.host,
    port: config.redis.port,
    password: config.redis.password,
    db: config.redis.db,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: true,
    retryStrategy: (times) => Math.min(times * 200, 2000),
    connectionName: `engine:${role}`,
  });

  client.on('error', (err) => {
    console.error(`[redis:${role}] ${err.message}`);
  });

  return client;
}

module.exports = { createClient };
