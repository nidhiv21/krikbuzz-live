import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createAsk } from './ai/ask.js';
import { createCommentary } from './ai/commentary.js';
import { createLlm } from './ai/llm.js';
import { createModerator } from './ai/moderation.js';
import { createSummariser } from './ai/summary.js';
import { createAuth } from './auth.js';
import { createBus } from './bus.js';
import { openDb } from './db.js';
import { HttpError } from './errors.js';
import { createHub } from './hub.js';
import { ballStore, createMatches, seedMatches } from './matches.js';
import { createPush } from './push.js';
import { createLimiter } from './ratelimit.js';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '../web/dist');

/** Build and start one instance. Tests call this too, with an in-memory database. */
export async function startServer(config, { llm = createLlm(config.llm), db: sharedDb = null, bus: sharedBus = null } = {}) {
  const instanceId = randomUUID();
  const db = sharedDb ?? (await openDb(config));
  await seedMatches(db, config);
  const bus = sharedBus ?? (await createBus(config.redisUrl));
  const [auth, push] = await Promise.all([createAuth({ db, config }), createPush({ db, config })]);
  const store = ballStore(db);

  const app = express();
  const server = createServer(app);
  const hub = createHub({ server, bus, instanceId, ...store });

  const summarise = createSummariser({ llm });
  const moderate = createModerator({ llm });
  const ask = createAsk({ llm });
  const commentary = createCommentary({
    llm, config: config.llm ?? {},
    hasViewers: async (id) => (await hub.room(id)).viewers() > 0,
    async save(ball, text, source) {
      await db.query('UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2', [ball.matchId, ball.seq, text, source]);
      await hub.publish({ type: 'commentary', matchId: ball.matchId, seq: ball.seq, text, source });
    },
  });

  async function summariseInnings(match, state, ball) {
    const data = await summarise(match, state, ball.innings);
    await db.query('INSERT INTO summaries (match_id, game, innings, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [match.id, ball.game, ball.innings, JSON.stringify(data)]);
    await hub.publish({ type: 'summary', matchId: match.id, summary: { game: ball.game, ...data } });
  }

  const matches = createMatches({
    db, hub, store, config, instanceId,
    // Runs after the ball has reached fans. Nothing here is awaited by the feed.
    onBall({ match, ball, state }) {
      commentary.add(match, ball);
      if (ball.wicket) push.wicket(match, ball).catch((err) => console.error('[push]', err.message));
      if (ball.score.inningsComplete) summariseInnings(match, state, ball).catch((err) => console.error('[summary]', err.message));
    },
  });

  const limiter = (name, limit, windowMs) => createLimiter({ name, limit, windowMs, redis: bus.redis });
  const limits = {
    signup: limiter('signup', 300, 600_000), loginIp: limiter('login-ip', 300, 600_000), login: limiter('login', 10, 60_000),
    chat: limiter('chat', 5, 10_000), ask: limiter('ask', 20, 60_000), push: limiter('push', 20, 60_000),
  };
  async function guard(res, limit, key, message) {
    const waitMs = await limit.take(key);
    if (!waitMs) return;
    const seconds = Math.ceil(waitMs / 1000);
    res.set('Retry-After', String(seconds));
    throw new HttpError(429, 'rate_limited', `${message} Try again in ${seconds}s.`, { retryAfter: seconds });
  }

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
    if (config.production) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (!req.path.startsWith('/api/')) return next();
    // Auth is a bearer header, never a cookie, so open CORS gives other sites no access to a fan's session.
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Cache-Control': 'no-store' });
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(express.json({ limit: '10kb' }));

  const api = express.Router();
  app.use('/api', api);

  api.get('/health', (_req, res) => res.json({ status: 'ok' }));
  api.get('/status', async (_req, res) => {
    const room = await hub.room('demo');
    res.json({ instanceId, database: config.databaseUrl ? 'postgres' : 'pglite', redis: Boolean(bus.redis), llm: llm.stats(), demo: { seq: room.last, viewers: room.viewers() }, uptimeSeconds: Math.round(process.uptime()) });
  });

  api.post('/auth/signup', async (req, res) => {
    await guard(res, limits.signup, req.ip, 'Too many sign-ups from this network.');
    res.status(201).json(await auth.signup(req.body));
  });
  api.post('/auth/login', async (req, res) => {
    await guard(res, limits.loginIp, req.ip, 'Too many log-in attempts.');
    await guard(res, limits.login, `${req.ip}:${String(req.body?.email).toLowerCase().slice(0, 254)}`, 'Too many log-in attempts.');
    res.json(await auth.login(req.body));
  });
  api.get('/auth/me', auth.required, (req, res) => res.json({ user: req.user }));

  api.get('/matches', async (_req, res) => res.json({ matches: await matches.list() }));
  api.get('/matches/:id', async (req, res) => res.json(await matches.snapshot(req.params.id)));
  api.get('/matches/:id/balls', async (req, res) => {
    const since = req.query.since ?? '0';
    if (typeof since !== 'string' || !/^\d{1,9}$/.test(since)) throw new HttpError(400, 'invalid_input', 'since must be a non-negative integer.');
    res.json(await matches.ballsSince(req.params.id, Number(since)));
  });
  api.post('/matches/:id/simulate', auth.admin, async (req, res) => {
    const count = req.body?.balls ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 60) throw new HttpError(400, 'invalid_input', 'balls must be a whole number from 1 to 60.');
    res.json({ balls: await matches.bowlMany(req.params.id, count) });
  });

  api.post('/matches/:id/predictions', auth.required, async (req, res) => {
    res.status(201).json({ prediction: await matches.predict(req.params.id, req.user, req.body) });
  });
  api.get('/matches/:id/predictions/me', auth.required, async (req, res) => res.json(await matches.myPredictions(req.params.id, req.user)));
  api.get('/matches/:id/leaderboard', async (req, res) => {
    await matches.requireRoom(req.params.id);
    res.json({ leaderboard: await matches.leaderboard(req.params.id) });
  });

  api.get('/matches/:id/chat', async (req, res) => {
    await matches.requireRoom(req.params.id);
    const rows = await db.query(
      `SELECT c.id, c.text, c.user_id AS "userId", u.name, u.role, c.created_at AS "createdAt"
       FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50`, [req.params.id]);
    res.json({ messages: rows.reverse().map((m) => ({ ...m, id: Number(m.id) })) });
  });
  api.post('/matches/:id/chat', auth.required, async (req, res) => {
    const matchId = req.params.id;
    await matches.requireRoom(matchId);
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 280) throw new HttpError(400, 'invalid_input', 'A message must be 1 to 280 characters.');
    await guard(res, limits.chat, `${matchId}:${req.user.id}`, 'You can send 5 messages every 10 seconds.');
    const verdict = await moderate(text);
    if (!verdict.allowed) throw new HttpError(422, 'message_blocked', 'This message was blocked because it looks abusive. Keep it about the cricket.');
    const [row] = await db.query('INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1,$2,$3) RETURNING id, created_at', [matchId, req.user.id, text]);
    const message = { id: Number(row.id), text, userId: req.user.id, name: req.user.name, role: req.user.role, createdAt: row.created_at };
    await hub.publish({ type: 'chat', matchId, message });
    res.status(201).json({ message });
  });

  api.post('/matches/:id/ask', auth.optional, async (req, res) => {
    const room = await matches.requireRoom(req.params.id);
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 300) throw new HttpError(400, 'invalid_input', 'A question must be 1 to 300 characters.');
    await guard(res, limits.ask, req.user?.id ?? req.ip, 'That is a lot of questions.');
    res.json(await ask({ match: room.match, question, loadGame: () => store.loadGame(room.match.id, room.state?.game ?? 1) }));
  });

  api.get('/matches/:id/summaries', async (req, res) => {
    await matches.requireRoom(req.params.id);
    const rows = await db.query('SELECT game, data FROM summaries WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT 4', [req.params.id]);
    res.json({ summaries: rows.map((r) => ({ game: r.game, ...r.data })) });
  });

  api.get('/push/key', (_req, res) => res.json({ publicKey: push.publicKey }));
  api.post('/matches/:id/push', async (req, res) => {
    const room = await matches.requireRoom(req.params.id);
    await guard(res, limits.push, req.ip, 'Too many requests.');
    await push.subscribe(room.match.id, room.state?.game ?? 1, req.body);
    res.status(201).json({ game: room.state?.game ?? 1 });
  });
  api.delete('/matches/:id/push', async (req, res) => { await push.unsubscribe(req.body?.endpoint); res.status(204).end(); });

  api.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'There is nothing at this address.')));

  if (existsSync(DIST)) {
    app.use('/assets', express.static(path.join(DIST, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(DIST, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
    app.get('/{*path}', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(DIST, 'index.html')));
  }

  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error('[api]', err);
    const known = err instanceof HttpError;
    res.status(status).json({
      error: known ? err.message : status === 400 ? 'The request body is not valid JSON.' : status === 413 ? 'The request is too large.' : status < 500 ? 'Bad request.' : 'Something went wrong. Please try again.',
      code: known ? err.code : status < 500 ? 'bad_request' : 'server_error', ...err.extra,
    });
  });

  await new Promise((resolve, reject) => server.once('error', reject).listen(config.port, resolve));
  const stopSimulator = config.simulator === false ? async () => {} : await matches.startSimulator();

  return {
    port: server.address().port, db, hub, matches,
    async close() {
      await stopSimulator();
      hub.close();
      await new Promise((resolve) => { server.close(resolve); setTimeout(() => server.closeAllConnections(), 500).unref(); });
      bus.close();
      if (!sharedDb) await db.close();
    },
  };
}
