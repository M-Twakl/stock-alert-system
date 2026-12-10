'use strict';

/**
 * The handful of Redis commands the cache uses, in memory.
 * Enough to test the Sorted Set cache without a Redis server.
 */
function fakeRedis() {
  const zsets = new Map(); // key -> Map(member -> score)
  const hashes = new Map(); // key -> Map(field -> value)
  const calls = { zadd: [], zrangebyscore: [], zrem: [], hset: [], hget: [], hdel: [], hmget: [] };

  const zset = (key) => {
    if (!zsets.has(key)) zsets.set(key, new Map());
    return zsets.get(key);
  };
  const hash = (key) => {
    if (!hashes.has(key)) hashes.set(key, new Map());
    return hashes.get(key);
  };

  const api = {
    zsets,
    hashes,
    calls,

    async zadd(key, score, member) {
      calls.zadd.push([key, score, member]);
      zset(key).set(String(member), Number(score));
      return 1;
    },

    async zrangebyscore(key, min, max, ...rest) {
      calls.zrangebyscore.push([key, min, max, ...rest]);
      const low = min === '-inf' ? -Infinity : Number(min);
      const high = max === '+inf' ? Infinity : Number(max);
      const limitIndex = rest.indexOf('LIMIT');
      const limit = limitIndex === -1 ? Infinity : Number(rest[limitIndex + 2]);

      return [...zset(key).entries()]
        .filter(([, score]) => score >= low && score <= high)
        .sort((a, b) => (a[1] - b[1]) || a[0].localeCompare(b[0]))
        .slice(0, limit)
        .map(([member]) => member);
    },

    async zrem(key, member) {
      calls.zrem.push([key, member]);
      return zset(key).delete(String(member)) ? 1 : 0;
    },

    async hset(key, field, value) {
      calls.hset.push([key, field, value]);
      hash(key).set(String(field), value);
      return 1;
    },

    async hget(key, field) {
      calls.hget.push([key, field]);
      return hash(key).get(String(field)) ?? null;
    },

    async hdel(key, field) {
      calls.hdel.push([key, field]);
      return hash(key).delete(String(field)) ? 1 : 0;
    },

    async hmget(key, ...fields) {
      calls.hmget.push([key, ...fields]);
      const flat = fields.flat();
      return flat.map((field) => hash(key).get(String(field)) ?? null);
    },

    pipeline() {
      const queued = [];
      const pipeline = {
        zadd: (...args) => { queued.push(['zadd', args]); return pipeline; },
        hset: (...args) => { queued.push(['hset', args]); return pipeline; },
        zrem: (...args) => { queued.push(['zrem', args]); return pipeline; },
        hdel: (...args) => { queued.push(['hdel', args]); return pipeline; },
        exec: async () => {
          for (const [name, args] of queued) await api[name](...args);
          return [];
        },
      };
      return pipeline;
    },
  };

  return api;
}

function alert(id, symbol, target, direction, userId = 1) {
  return { id, user_id: userId, symbol, target_price: target, direction };
}

module.exports = { fakeRedis, alert };
