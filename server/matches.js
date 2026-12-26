import { applyBall, BUCKETS, bucketFor, currentInnings, hasOverStarted, nextOver, POINTS_ADJACENT, POINTS_EXACT, pointsFor, scoreOf } from '../shared/cricket.js';
import { TEAMS } from '../shared/teams.js';
import { HttpError } from './errors.js';
import { simulateBall } from './simulator.js';

const LEASE_SECONDS = 6;
const fromRow = (r) => ({ ...r.data, commentary: r.commentary, commentarySource: r.commentary_source });

export async function seedMatches(db, config) {
  const add = (id, title, overs, auto) => db.query(
    `INSERT INTO matches (id, title, teams, overs, auto) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
    [id, title, JSON.stringify(TEAMS), overs, auto]);
  await add('demo', 'Always-live demo match', config.demoOvers, true);
  await add('exhibition', 'Exhibition match, bowled by the admin', 5, false);
}

/** Database reads the hub needs. */
export function ballStore(db) {
  const matches = new Map();
  return {
    async getMatch(id) {
      if (!matches.has(id)) {
        const [row] = await db.query('SELECT id, title, teams, overs, auto FROM matches WHERE id = $1', [id]);
        if (!row) return null; // unknown ids are not cached, so they cannot fill memory
        matches.set(id, row);
      }
      return matches.get(id);
    },
    async loadState(id) {
      const [row] = await db.query('SELECT seq, state FROM matches WHERE id = $1', [id]);
      return row;
    },
    async loadBalls(id, since, limit) {
      const rows = await db.query(
        'SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3', [id, since, limit]);
      return rows.map(fromRow);
    },
    async loadGame(id, game) {
      const rows = await db.query(
        'SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND game = $2 ORDER BY seq', [id, game]);
      return rows.map(fromRow);
    },
  };
}

export function createMatches({ db, hub, store, config, instanceId, onBall }) {
  async function requireRoom(id) {
    const room = await hub.room(id);
    if (!room) throw new HttpError(404, 'match_not_found', 'There is no match with this id.');
    return room;
  }

  /**
   * Bowl one ball. Storing it, updating the score and scoring predictions is one transaction holding
   * the match row lock, so seq has no gaps and no prediction can slip in once its over has begun.
   */
  async function bowl(match, { needLease }) {
    const result = await db.tx(async (q) => {
      const [row] = await q(
        `SELECT seq, state, (lease_owner IS NOT NULL AND lease_owner <> $2 AND lease_until > now()) AS leased_elsewhere
         FROM matches WHERE id = $1 FOR UPDATE`, [match.id, instanceId]);
      if (needLease && row.leased_elsewhere) return null;

      const draft = simulateBall(match, row.state);
      const state = applyBall(match, row.state, draft);
      const ball = { seq: row.seq + 1, ...draft, score: scoreOf(match, state), ts: Date.now() };

      // clock_timestamp(), not now(): the time after the lock was won, not when the transaction began.
      await q('INSERT INTO balls (match_id, seq, game, innings, over_no, data, created_at) VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())',
        [match.id, ball.seq, ball.game, ball.innings, ball.over, JSON.stringify(ball)]);
      await q('UPDATE matches SET seq = $2, state = $3 WHERE id = $1', [match.id, ball.seq, JSON.stringify(state)]);
      if (needLease) {
        await q(`UPDATE matches SET lease_owner = $2, lease_until = now() + make_interval(secs => $3) WHERE id = $1`,
          [match.id, instanceId, LEASE_SECONDS]);
      }

      const inn = currentInnings(state);
      const over = inn.overs[inn.overs.length - 1];
      let overResult = null;
      if (over.complete) {
        const by = (points) => BUCKETS.filter((b) => pointsFor(b, over.runs) === points);
        const scored = await q(
          `UPDATE predictions SET status = 'scored', actual_runs = $5, points = CASE
             WHEN bucket = ANY($6::text[]) THEN ${POINTS_EXACT} WHEN bucket = ANY($7::text[]) THEN ${POINTS_ADJACENT} ELSE 0 END
           WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'open' RETURNING user_id`,
          [match.id, ball.game, ball.innings, over.over, over.runs, by(POINTS_EXACT), by(POINTS_ADJACENT)]);
        overResult = { game: ball.game, innings: ball.innings, over: over.over, runs: over.runs, bucket: bucketFor(over.runs), predictions: scored.length };
      }
      if (inn.complete) { // overs that will now never be bowled
        await q(`UPDATE predictions SET status = 'void' WHERE match_id = $1 AND game = $2 AND innings = $3 AND status = 'open'`,
          [match.id, ball.game, ball.innings]);
      }
      if (match.auto && ball.game !== row.state?.game && ball.game > config.demoKeepGames) {
        await q('DELETE FROM balls WHERE match_id = $1 AND game <= $2', [match.id, ball.game - config.demoKeepGames]);
      }
      return { ball, state, overResult };
    });
    if (!result) return null;

    await hub.publish({ type: 'ball', matchId: match.id, ball: result.ball });
    onBall({ match, ...result });
    if (result.overResult) {
      leaderboard(match.id, 10)
        .then((board) => hub.publish({ type: 'leaderboard', matchId: match.id, over: result.overResult, leaderboard: board }))
        .catch((err) => console.error('[leaderboard]', err.message));
    }
    return result.ball;
  }

  async function leaderboard(matchId, limit = 50) {
    return db.query(
      `SELECT RANK() OVER (ORDER BY SUM(p.points) DESC)::int AS rank, p.user_id AS "userId", u.name,
              SUM(p.points)::int AS points,
              COUNT(*) FILTER (WHERE p.status = 'scored' AND p.points = ${POINTS_EXACT})::int AS correct,
              COUNT(*) FILTER (WHERE p.status = 'scored')::int AS predictions
       FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.match_id = $1
       GROUP BY p.user_id, u.name ORDER BY points DESC, correct DESC, MIN(p.created_at) LIMIT $2`, [matchId, limit]);
  }

  return {
    requireRoom, leaderboard,

    async list() {
      const rows = await db.query('SELECT id FROM matches ORDER BY auto DESC, id');
      return Promise.all(rows.map(async ({ id }) => describe(await hub.room(id))));
    },
    async snapshot(id) {
      const room = await requireRoom(id);
      return { match: describe(room), teams: room.match.teams, state: room.state, seq: room.last, viewers: room.viewers(), recentBalls: room.recent(60) };
    },
    async ballsSince(id, since) {
      const room = await requireRoom(id);
      const oldest = room.ring[0]?.seq ?? room.last + 1;
      if (since >= oldest - 1) return { balls: room.recent(room.last - since), lastSeq: room.last };
      return { balls: await store.loadBalls(id, since, null), lastSeq: room.last };
    },
    async bowlMany(id, count) {
      const { match } = await requireRoom(id);
      const balls = [];
      for (let i = 0; i < count; i++) balls.push(await bowl(match, { needLease: false }));
      return balls;
    },

    async predict(id, user, body) {
      const { match } = await requireRoom(id);
      const { innings, over, bucket, game } = body ?? {};
      const bad = (m) => new HttpError(400, 'invalid_input', m);
      if (innings !== 1 && innings !== 2) throw bad('innings must be 1 or 2.');
      if (!Number.isInteger(over) || over < 1 || over > match.overs) throw bad(`over must be a whole number from 1 to ${match.overs}.`);
      if (!BUCKETS.includes(bucket)) throw bad(`bucket must be one of ${BUCKETS.join(', ')}.`);
      if (game !== undefined && !Number.isInteger(game)) throw bad('game must be a whole number.');

      return db.tx(async (q) => {
        // FOR SHARE waits for a ball in progress and holds the next one back until this insert commits.
        const [{ state }] = await q('SELECT state FROM matches WHERE id = $1 FOR SHARE', [id]);
        const next = nextOver(match, state);
        const current = state?.game ?? 1;
        const isNext = innings === next.innings && over === next.over;
        const inGame = isNext ? next.game : current;
        const locked = !isNext && (state?.status === 'complete' || hasOverStarted(state ?? { innings: [] }, innings, over));
        if (locked || (game !== undefined && game !== inGame)) {
          throw new HttpError(409, 'over_locked', 'Predictions for this over are locked.', { next });
        }
        const [row] = await q(
          `INSERT INTO predictions (match_id, game, innings, over_no, user_id, bucket, created_at) VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())
           ON CONFLICT DO NOTHING RETURNING game, innings, over_no AS over, bucket, status, points`,
          [id, inGame, innings, over, user.id, bucket]);
        if (!row) throw new HttpError(409, 'already_predicted', 'You have already predicted this over.');
        return row;
      });
    },

    async myPredictions(id, user) {
      await requireRoom(id);
      const predictions = await db.query(
        `SELECT game, innings, over_no AS over, bucket, status, actual_runs AS "actualRuns", points
         FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY game DESC, innings DESC, over_no DESC LIMIT 20`, [id, user.id]);
      const [me] = await db.query(
        `WITH t AS (SELECT user_id, SUM(points)::int AS points FROM predictions WHERE match_id = $1 GROUP BY user_id)
         SELECT points, (SELECT COUNT(*)::int + 1 FROM t o WHERE o.points > t.points) AS rank FROM t WHERE user_id = $2`, [id, user.id]);
      return { predictions, points: me?.points ?? 0, rank: me?.rank ?? null };
    },

    /** Keep every auto match moving. With several instances the lease lets exactly one of them bowl. */
    async startSimulator() {
      const autos = await db.query('SELECT id FROM matches WHERE auto');
      const timers = new Map();
      let stopped = false;
      const inFlight = new Set();
      for (const { id } of autos) {
        const { match } = await requireRoom(id);
        let due = Date.now();
        const tick = async () => {
          const work = bowl(match, { needLease: true }).catch((err) => console.error('[simulator]', err.message));
          inFlight.add(work);
          await work;
          inFlight.delete(work);
          if (stopped) return;
          due = Math.max(due + config.ballIntervalMs, Date.now()); // fixed cadence, no drift from slow queries
          timers.set(id, setTimeout(tick, due - Date.now()));
        };
        tick();
      }
      return async () => {
        stopped = true;
        for (const t of timers.values()) clearTimeout(t);
        await Promise.all(inFlight);
        await db.query('UPDATE matches SET lease_owner = NULL WHERE lease_owner = $1', [instanceId]).catch(() => {});
      };
    },
  };

  function describe(room) {
    const { match, state } = room;
    return {
      id: match.id, title: match.title, overs: match.overs, alwaysLive: match.auto,
      teams: match.teams.map(({ name, short }) => ({ name, short })),
      status: state ? state.status : 'upcoming', game: state?.game ?? 1, seq: room.last,
      score: state ? scoreOf(match, state) : null, nextOver: nextOver(match, state),
    };
  }
}
