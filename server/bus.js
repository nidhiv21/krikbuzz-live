import { randomUUID } from 'node:crypto';

/**
 * Carries events between instances. Without REDIS_URL there is one instance and nothing to carry.
 * Local delivery never waits for Redis: the hub delivers first, then the bus tells the other instances.
 */
export async function createBus(redisUrl) {
  if (!redisUrl) return { redis: null, publish() {}, subscribe() {}, close() {} };
  const { Redis } = await import('ioredis');
  const origin = randomUUID();
  const channel = 'krikbuzz:events';
  const pub = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const sub = new Redis(redisUrl);
  for (const [name, client] of [['pub', pub], ['sub', sub]]) {
    client.on('error', (err) => console.error(`[redis ${name}]`, err.message));
  }
  return {
    redis: pub,
    publish(event) {
      pub.publish(channel, JSON.stringify({ origin, event })).catch((err) => console.error('[bus]', err.message));
    },
    subscribe(handler) {
      sub.subscribe(channel).catch((err) => console.error('[bus]', err.message));
      sub.on('message', (_, raw) => {
        const message = JSON.parse(raw);
        if (message.origin !== origin) handler(message.event);
      });
    },
    close() { pub.disconnect(); sub.disconnect(); },
  };
}
