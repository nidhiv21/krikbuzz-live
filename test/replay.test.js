import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, range } from './helpers.js';

test('replay from the database when the fan is further behind than memory', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  await s.matches.bowlMany('demo', 700);
  const room = await s.hub.room('demo');
  room.ring.splice(0, room.ring.length - 20);
  const fan = s.socket(3);
  await fan.hello();
  await s.matches.bowlMany('demo', 5);
  await fan.until((m) => m.some((x) => x.type === 'ball' && x.seq === 705));
  assert.deepEqual(fan.balls().map((b) => b.seq), range(4, 705));
});

test('bad connections are refused, and a seq from the future does not go silent', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  assert.equal(await s.socket(0, 'nope').closed, 4404);
  assert.equal(await s.socket('-1').closed, 4400);
  const ahead = s.socket(99999);
  assert.equal((await ahead.hello()).since, 0);
  await s.matches.bowlMany('demo', 1);
  await ahead.until((m) => m.some((x) => x.type === 'ball'));
});

test('the simulator resumes after a restart with no gap in seq', async (t) => {
  const { openDb } = await import('../server/db.js');
  const db = await openDb({ dataDir: 'memory://' });
  const one = await boot({}, { db });
  await one.matches.bowlMany('demo', 30);
  const before = (await one.get('/api/matches/demo')).body.state;
  await one.close();
  const two = await boot({}, { db });
  t.after(async () => { await two.close(); await db.close(); });
  assert.deepEqual((await two.get('/api/matches/demo')).body.state, before);
  await two.matches.bowlMany('demo', 3);
  assert.deepEqual((await two.get('/api/matches/demo/balls?since=0')).body.balls.map((b) => b.seq), range(1, 33));
});
