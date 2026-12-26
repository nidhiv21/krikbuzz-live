import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, range } from './helpers.js';

test('50 clients get every ball, in order, within 1 second', async (t) => {
  const s = await boot({ simulator: true, ballIntervalMs: 200 });
  t.after(() => s.close());
  const fans = range(1, 50).map(() => s.socket());
  const hellos = await Promise.all(fans.map((f) => f.hello()));
  const until = Math.max(...hellos.map((h) => h.lastSeq)) + 25;
  await Promise.all(fans.map((f) => f.until((m) => m.some((x) => x.type === 'ball' && x.seq >= until))));
  let worst = 0;
  for (const [i, f] of fans.entries()) {
    const seqs = f.balls().map((b) => b.seq);
    assert.deepEqual(seqs, range(hellos[i].since + 1, seqs.at(-1)));
    worst = Math.max(worst, ...f.balls().map((b) => b.receivedAt - b.ts));
  }
  t.diagnostic(`worst delivery time ${worst} ms`);
  assert.ok(worst < 1000, `worst delivery ${worst} ms`);
  fans.forEach((f) => f.ws.close());
});

test('a reconnecting fan gets every missed ball, in order, before live ones', async (t) => {
  const s = await boot({ simulator: true, ballIntervalMs: 60 });
  t.after(() => s.close());
  const first = s.socket(0);
  const seen = await first.until((m) => m.filter((x) => x.type === 'ball').length >= 10 && m.filter((x) => x.type === 'ball').at(-1).seq);
  first.ws.terminate();
  await s.socket().until((m) => m.some((x) => x.type === 'ball' && x.seq > seen + 15));
  // Many fans come back at once while balls keep coming.
  const back = range(1, 20).map((i) => ({ since: seen - (i % 5), fan: s.socket(seen - (i % 5)) }));
  await Promise.all(back.map(({ fan }) => fan.until((m) => m.some((x) => x.type === 'ball' && x.seq > seen + 40))));
  for (const { since, fan } of back) {
    const seqs = fan.balls().map((b) => b.seq);
    assert.deepEqual(seqs, range(since + 1, seqs.at(-1)));
  }
});
