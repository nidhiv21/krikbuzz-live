import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { currentInnings, nextOver, pointsFor } from '../shared/cricket.js';
import { boot, range } from './helpers.js';

let s, admin;
before(async () => { s = await boot({ databaseUrl: process.env.TEST_CONTRACT_DATABASE_URL, poolSize: Number(process.env.TEST_POOL_SIZE) || 10 }); admin = await s.admin(); });
after(() => s.close());
const bowl = (balls, id = 'demo') => s.post(`/api/matches/${id}/simulate`, { balls }, admin);
const snap = async (id = 'demo') => (await s.get(`/api/matches/${id}`)).body;

test('health', async () => {
  const r = await s.get('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: 'ok' });
});

test('signup and login return a token and a user, never a password', async () => {
  const creds = { email: 'Asha@Example.com', password: 'secret-pass' };
  const up = await s.post('/api/auth/signup', { ...creds, name: 'Asha', role: 'admin' });
  assert.equal(up.status, 201);
  assert.ok(up.body.token);
  assert.deepEqual(Object.keys(up.body.user).sort(), ['email', 'id', 'name', 'role']);
  assert.equal(up.body.user.role, 'fan', 'a role in the body is ignored');
  assert.equal((await s.post('/api/auth/login', creds)).status, 200);
  assert.equal((await s.post('/api/auth/signup', { ...creds, name: 'Again' })).status, 409);
  assert.equal((await s.post('/api/auth/login', { ...creds, password: 'nope-nope' })).status, 401);
  assert.equal((await s.post('/api/auth/login', { email: 'nobody@example.com', password: 'x' })).status, 401);
  assert.equal((await s.post('/api/auth/signup', { email: 'x', password: 'secret-pass', name: 'X' })).status, 400);
  assert.equal((await s.post('/api/auth/signup', { email: 'a@b.co', password: '123', name: 'X' })).status, 400);
  assert.equal((await s.post('/api/auth/login', { email: { $gt: '' }, password: 'x' })).status, 400);
});

test('simulate is admin only, checked on the server', async () => {
  const fan = await s.fan();
  assert.equal((await s.post('/api/matches/exhibition/simulate', {})).status, 401);
  assert.equal((await s.post('/api/matches/exhibition/simulate', {}, 'garbage')).status, 401);
  assert.equal((await s.post('/api/matches/exhibition/simulate', {}, fan.token)).status, 403);
  assert.equal((await bowl(1, 'exhibition')).status, 200);
  assert.equal((await bowl(1000)).status, 400);
});

test('matches, balls since a seq, and errors', async () => {
  await bowl(12);
  const list = (await s.get('/api/matches')).body.matches;
  assert.equal(list[0].id, 'demo');
  const last = (await snap()).seq;
  const all = (await s.get('/api/matches/demo/balls?since=0')).body.balls;
  assert.deepEqual(all.map((b) => b.seq), range(1, last));
  const tail = (await s.get(`/api/matches/demo/balls?since=${last - 3}`)).body.balls;
  assert.deepEqual(tail.map((b) => b.seq), range(last - 2, last));
  assert.deepEqual((await s.get(`/api/matches/demo/balls?since=${last}`)).body.balls, []);
  assert.equal((await s.get('/api/matches/demo/balls?since=abc')).status, 400);
  assert.equal((await s.get('/api/matches/nope/balls')).status, 404);
  assert.equal((await s.get('/api/nope')).status, 404);
  assert.equal((await s.call('POST', '/api/auth/login', { raw: '{bad' })).status, 400);
});

test('scoreboard equals the sum of the stored balls', async () => {
  await bowl(40);
  const { state } = await snap();
  const inn = currentInnings(state);
  const balls = (await s.get('/api/matches/demo/balls?since=0')).body.balls.filter((b) => b.game === state.game && b.innings === state.current);
  assert.equal(inn.runs, balls.reduce((t, b) => t + b.runs, 0));
  assert.equal(inn.wickets, balls.filter((b) => b.wicket).length);
  assert.equal(inn.legalBalls, balls.filter((b) => b.legal).length);
  assert.equal(balls.at(-1).score.runs, inn.runs);
});

test('predictions: validation, one per over, locked at the first ball, scored after the over', async () => {
  const path = '/api/matches/demo/predictions';
  const fans = await Promise.all([s.fan('Zero'), s.fan('Six'), s.fan('Eleven')]);
  const { innings, over } = (await snap()).match.nextOver;
  assert.equal((await s.post(path, { innings, over, bucket: '0-5' })).status, 401);
  assert.equal((await s.post(path, { innings, over, bucket: '7-9' }, fans[0].token)).status, 400);
  assert.equal((await s.post(path, { innings: 3, over, bucket: '0-5' }, fans[0].token)).status, 400);
  assert.equal((await s.post(path, { innings, over: 21, bucket: '0-5' }, fans[0].token)).status, 400);

  const buckets = ['0-5', '6-10', '11+'];
  const placed = await Promise.all(fans.map((f, i) => s.post(path, { innings, over, bucket: buckets[i] }, f.token)));
  assert.deepEqual(placed.map((r) => r.status), [201, 201, 201]);
  const again = await Promise.all(range(1, 5).map(() => s.post(path, { innings, over, bucket: '11+' }, fans[0].token)));
  assert.ok(again.every((r) => r.status === 409 && r.body.code === 'already_predicted'));

  const same = (n) => n.innings === innings && n.over === over;
  while (same((await snap()).match.nextOver)) await bowl(1); // the over has now begun
  const late = await s.fan('Late');
  const locked = await s.post(path, { innings, over, bucket: '0-5' }, late.token);
  assert.equal(locked.status, 409);
  assert.equal(locked.body.code, 'over_locked');

  let done;
  do { done = (await bowl(1)) && (await snap()).state.innings[innings - 1]?.overs[over - 1]; } while (!done.complete);
  for (const [i, f] of fans.entries()) {
    const mine = (await s.get(`${path}/me`, f.token)).body.predictions[0];
    assert.equal(mine.status, 'scored');
    assert.equal(mine.actualRuns, done.runs);
    assert.equal(mine.points, pointsFor(buckets[i], done.runs));
  }
  const board = (await s.get('/api/matches/demo/leaderboard')).body.leaderboard;
  assert.equal(board[0].points, 10);
  assert.ok(board.every((r, i) => !i || r.points <= board[i - 1].points));
});

test('predictions racing the first ball are either in time or rejected, never late', async () => {
  const fans = await Promise.all(range(1, 12).map(() => s.fan()));
  let next = (await snap()).match.nextOver;
  do { await bowl(1); next = nextOver({ overs: 20 }, (await snap()).state); }
  while (currentInnings((await snap()).state).legalBalls % 6 !== 0);
  next = (await snap()).match.nextOver;
  const results = await Promise.all(fans.flatMap((f, i) => [
    s.post('/api/matches/demo/predictions', { innings: next.innings, over: next.over, bucket: '6-10' }, f.token),
    ...(i === 5 ? [bowl(1)] : []),
  ]));
  assert.ok(results.every((r) => [200, 201, 409].includes(r.status)));
  const [{ late }] = await s.db.query(
    `SELECT COUNT(*)::int AS late FROM predictions p JOIN balls b ON b.match_id = p.match_id AND b.game = p.game AND b.innings = p.innings AND b.over_no = p.over_no
     WHERE p.created_at > b.created_at`);
  assert.equal(late, 0);
});

test('chat: login, limits, moderation, realtime delivery', async () => {
  const path = '/api/matches/demo/chat';
  const [fan, rude] = await Promise.all([s.fan('Chatty'), s.fan('Rude')]);
  assert.equal((await s.post(path, { text: 'hi' })).status, 401);
  assert.equal((await s.post(path, { text: '  ' }, fan.token)).status, 400);
  const socket = s.socket();
  await socket.hello();
  const blocked = await s.post(path, { text: 'you are a f u c k i n g idiot' }, rude.token);
  assert.equal(blocked.status, 422);
  const sent = await Promise.all(range(1, 7).map((i) => s.post(path, { text: `What an over! ${i}` }, fan.token)));
  assert.equal(sent.filter((r) => r.status === 201).length, 5);
  const limited = sent.filter((r) => r.status === 429);
  assert.equal(limited.length, 2);
  assert.ok(Number(limited[0].headers.get('retry-after')) >= 1);
  const chats = await socket.until((m) => { const c = m.filter((x) => x.type === 'chat'); return c.length === 5 && c; });
  assert.equal(chats[0].message.name, 'Chatty');
  const history = (await s.get(path)).body.messages;
  assert.ok(!history.some((m) => m.name === 'Rude'), 'a blocked message is not stored');
  socket.ws.close();
});

test('ask answers from stored data and refuses the rest', async () => {
  const ask = async (question) => (await s.post('/api/matches/demo/ask', { question })).body;
  const { state } = await snap();
  const balls = (await s.get('/api/matches/demo/balls?since=0')).body.balls.filter((b) => b.game === state.game);
  const runs = {};
  for (const b of balls) runs[b.batter] = (runs[b.batter] ?? 0) + b.batRuns;
  const best = Math.max(...Object.values(runs));
  const top = await ask('Who is the top scorer?');
  assert.match(top.answer, new RegExp(`\\b${best}\\b`));
  for (const [name, r] of Object.entries(runs)) if (r === best) assert.ok(top.answer.includes(name));
  for (const q of ['How many runs has Virat Kohli scored?', 'Who won the 2011 World Cup?', 'Who will win?', 'What is the weather like?']) {
    const r = await ask(q);
    assert.equal(r.answered, false, q);
    assert.doesNotMatch(r.answer, /\d/);
  }
  assert.equal((await s.post('/api/matches/demo/ask', {})).status, 400);
});

test('every ball gets commentary and a finished innings gets a summary with 3 highlights', async () => {
  const start = (await snap('exhibition')).seq;
  const socket = s.socket(start, 'exhibition');
  await socket.hello();
  await bowl(60, 'exhibition');
  const { summary } = await socket.until((m) => m.find((x) => x.type === 'summary'));
  assert.equal(summary.highlights.length, 3);
  await socket.until((m) => m.filter((x) => x.type === 'commentary').length === 60);
  const stored = (await s.get(`/api/matches/exhibition/balls?since=${start}`)).body.balls;
  assert.ok(stored.every((b) => b.commentary?.length > 5));
  assert.equal((await s.get('/api/matches/exhibition/summaries')).body.summaries[0].highlights.length, 3);
  socket.ws.close();
});

test('push accepts real push services only', async () => {
  const keys = { p256dh: 'x', auth: 'y' };
  assert.ok((await s.get('/api/push/key')).body.publicKey);
  for (const endpoint of ['http://169.254.169.254/', 'https://evil.example/', 'https://fcm.googleapis.com.evil.example/x']) {
    assert.equal((await s.post('/api/matches/demo/push', { subscription: { endpoint, keys } })).status, 400);
  }
  assert.equal((await s.post('/api/matches/demo/push', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys } })).status, 201);
  assert.equal((await s.call('DELETE', '/api/matches/demo/push', { body: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' } })).status, 204);
});

test('reviewer logins exist only when switched on', async (t) => {
  const { TEST_LOGINS } = await import('../server/auth.js');
  assert.equal((await s.post('/api/auth/login', TEST_LOGINS[1])).status, 401);
  const open = await boot({ seedTestLogins: true });
  t.after(() => open.close());
  const roles = await Promise.all(TEST_LOGINS.map(async (l) => (await open.post('/api/auth/login', l)).body.user.role));
  assert.deepEqual(roles, ['fan', 'admin']);
});
