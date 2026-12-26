import { randomUUID } from 'node:crypto';

// Atomic sliding window: concurrent requests on different instances cannot both take the last slot.
const LUA = `
local t = redis.call('TIME'); local now = t[1]*1000 + math.floor(t[2]/1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
  local first = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1, first[2] + ARGV[1] - now)
end
redis.call('ZADD', KEYS[1], now, ARGV[3]); redis.call('PEXPIRE', KEYS[1], ARGV[1]); return 0`;

/** Sliding-window limiter. `take(key)` returns 0 when allowed, else the milliseconds to wait. */
export function createLimiter({ name, limit, windowMs, redis = null, now = Date.now }) {
  const hits = new Map();
  if (!redis) {
    setInterval(() => {
      for (const [key, times] of hits) if (times[times.length - 1] <= now() - windowMs) hits.delete(key);
    }, Math.max(windowMs, 10_000)).unref();
  }
  function takeLocal(key) {
    const t = now();
    const times = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
    hits.set(key, times);
    if (times.length >= limit) return Math.max(1, times[0] + windowMs - t);
    times.push(t);
    return 0;
  }
  return {
    async take(key) {
      if (!redis) return takeLocal(key);
      try {
        return Number(await redis.eval(LUA, 1, `krikbuzz:rl:${name}:${key}`, windowMs, limit, randomUUID()));
      } catch {
        return takeLocal(key); // Redis down: still limited, per instance
      }
    },
  };
}
