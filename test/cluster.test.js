// Two instances, one database, one bus. By default the database is in memory and the bus is an in-process
// stand-in that also drops messages. With TEST_DATABASE_URL and TEST_REDIS_URL set (as in CI), the real ones are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { boot, range } from './helpers.js';

const real = process.env.TEST_DATABASE_URL && process.env.TEST_REDIS_URL;

function lossyBuses(dropEvery) {
  const handlers = [];
  let n = 0;
  return [0, 1].map((me) => ({
    redis: { eval: () => Promise.reject(new Error('stand-in')) },
    publish(event) {
      if (event.type === 'ball' && ++n % dropEvery === 0) return;
      setImmediate(() => handlers[1 - me]?.(JSON.parse(JSON.stringify(event))));
    },
    subscribe(fn) { handlers[me] = fn; },
    close() {},
  }));
}

test(`two instances ${real ? 'on Postgres and Redis' : 'with a lossy bus'}: one bowls, fans on both get every ball`, async (t) => {
  const shared = { simulator: true, ballIntervalMs: 150, databaseUrl: process.env.TEST_DATABASE_URL, redisUrl: process.env.TEST_REDIS_URL };
  const db = real ? undefined : await openDb({ dataDir: 'memory://' });
  const buses = real ? [] : lossyBuses(4);
  const a = await boot(shared, { db, bus: buses[0] });
  const b = await boot(shared, { db, bus: buses[1] });
  t.after(async () => { await a.close(); await b.close(); await db?.close(); });

  const fans = [a, b].flatMap((s) => range(1, 25).map(() => s.socket()));
  const hellos = await Promise.all(fans.map((f) => f.hello()));
  const goal = Math.max(...hellos.map((h) => h.lastSeq)) + 20;
  await Promise.all(fans.map((f) => f.until((m) => m.some((x) => x.type === 'ball' && x.seq >= goal), 20_000)));
  for (const [i, f] of fans.entries()) {
    const seqs = f.balls().map((x) => x.seq);
    assert.deepEqual(seqs, range(hellos[i].since + 1, seqs.at(-1)));
  }

  const fan = await a.fan('Across');
  const posted = await a.post('/api/matches/demo/chat', { text: 'hello from the other instance' }, fan.token);
  assert.equal(posted.status, 201);
  await fans.at(-1).until((m) => m.some((x) => x.type === 'chat'));
});

test('when the bowling instance dies the other takes over', { skip: real }, async (t) => {
  const db = await openDb({ dataDir: 'memory://' });
  const buses = lossyBuses(1e9);
  const a = await boot({ simulator: true, ballIntervalMs: 100 }, { db, bus: buses[0] });
  const b = await boot({ simulator: true, ballIntervalMs: 100 }, { db, bus: buses[1] });
  t.after(async () => { await b.close(); await db.close(); });
  const fan = b.socket();
  await fan.hello();
  const [{ lease_owner: first }] = await db.query(`SELECT lease_owner FROM matches WHERE id = 'demo'`);
  await a.close();
  const at = (await b.get('/api/matches/demo')).body.seq;
  await fan.until((m) => m.some((x) => x.type === 'ball' && x.seq > at + 5));
  const [{ lease_owner: second }] = await db.query(`SELECT lease_owner FROM matches WHERE id = 'demo'`);
  assert.notEqual(first, second);
});
