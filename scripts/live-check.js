// Runs the assignment's checks against a deployed link: node scripts/live-check.js https://your-app.example
// 50 clients, latency, ordering, reconnect replay and the HTTP contract. Takes about 30 seconds.
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const CLIENTS = 50, WATCH_MS = 15_000;
let failed = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { body, token } = {}) {
  const sent = Date.now();
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  return { status: res.status, body: await res.json().catch(() => null), sent, date: Date.parse(res.headers.get('date')) };
}
function fan(since) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  const balls = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'ball') balls.push({ seq: m.seq, ts: m.ts, at: Date.now() }); });
  ws.on('error', (err) => console.log('  socket error', err.message));
  return { ws, balls, open: new Promise((r) => { ws.on('open', r); ws.on('close', r); }) };
}
const contiguous = (balls) => balls.every((b, i) => !i || b.seq === balls[i - 1].seq + 1);

const health = await call('/api/health');
check(health.status === 200 && health.body?.status === 'ok', 'GET /api/health');

const start = (await call('/api/matches/demo/balls?since=0')).body.balls.at(-1).seq;
const fans = Array.from({ length: CLIENTS }, () => fan(start));
await Promise.all(fans.map((f) => f.open));
await sleep(WATCH_MS);
const seen = Math.min(...fans.map((f) => f.balls.at(-1)?.seq ?? 0));
check(fans.every((f) => f.balls[0]?.seq === start + 1 && contiguous(f.balls)) && seen > start, `${CLIENTS} clients each got every ball in order (${seen - start} balls)`);

// Spread between the first and last client to get a ball needs no clock agreement with the server.
const arrivals = new Map();
for (const f of fans) for (const b of f.balls.slice(1)) if (b.seq <= seen) arrivals.set(b.seq, [...(arrivals.get(b.seq) ?? []), b]);
const lists = [...arrivals.values()];
const spread = Math.max(...lists.map((l) => Math.max(...l.map((b) => b.at)) - Math.min(...l.map((b) => b.at))));
check(spread < 1000, `slowest client is ${spread} ms behind the fastest`);
console.log(`      bowled-to-received: worst ${Math.max(...lists.flat().map((b) => b.at - b.ts))} ms (meaningful only if this clock matches the server's)`);
const times = fans[0].balls.map((b) => b.at);
const gap = Math.max(...times.slice(1).map((t, i) => t - times[i]));
check(gap <= 3000, `longest wait between balls ${gap} ms`);

const left = seen - 3;
const back = fan(left);
await back.open;
await sleep(4000);
check(back.balls[0]?.seq === left + 1 && contiguous(back.balls) && back.balls.at(-1).seq > seen, `reconnect from seq ${left} replays then goes live (${back.balls.length} balls)`);
for (const f of [...fans, back]) f.ws.close();

const password = randomBytes(12).toString('hex');
const email = `check-${randomBytes(6).toString('hex')}@example.com`;
const signup = await call('/api/auth/signup', { body: { email, password, name: 'Live check' } });
const token = signup.body?.token;
check(Boolean(token) && Boolean((await call('/api/auth/login', { body: { email, password } })).body?.token), 'signup and login');
check((await call('/api/matches/demo/simulate', { body: {}, token })).status === 403, 'a fan cannot simulate');
const { nextOver } = (await call('/api/matches/demo')).body.match;
const pick = { ...nextOver, bucket: '6-10' };
const first = await call('/api/matches/demo/predictions', { body: pick, token });
check([201, 409].includes(first.status), `prediction for over ${nextOver.over} (${first.status})`);
check((await call('/api/matches/demo/predictions', { body: pick, token })).status === 409, 'the second prediction is refused');
check(Array.isArray((await call('/api/matches/demo/leaderboard')).body.leaderboard), 'leaderboard');
check((await call('/api/matches/demo/chat', { body: { text: 'you are a stupid idiot' }, token })).status === 422, 'abuse is blocked');
const ask = async (question) => (await call('/api/matches/demo/ask', { body: { question }, token })).body.answer;
const top = await ask('who is the top scorer?');
check(/\d|No runs/.test(top), `ask: ${top}`);
const refusal = await ask('who won the 2011 world cup?');
check(!/\d/.test(refusal), `ask refuses: ${refusal}`);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
