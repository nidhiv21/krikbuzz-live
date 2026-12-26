import * as webpush from 'web-push';
import { HttpError } from './errors.js';

// Subscriptions carry a URL we will POST to, so only real browser push services are accepted.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];

export async function createPush({ db, config }) {
  // Keys are made once and kept in the database, so push works with no setup and survives restarts.
  await db.query(`INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(webpush.generateVAPIDKeys())]);
  const [{ value: keys }] = await db.query(`SELECT value FROM settings WHERE key = 'vapid'`);
  const options = {
    TTL: 120,
    vapidDetails: { subject: config.pushSubject ?? 'https://github.com/krikbuzz-live', publicKey: keys.publicKey, privateKey: keys.privateKey },
  };

  return {
    publicKey: keys.publicKey,
    async subscribe(matchId, game, body) {
      const sub = body?.subscription;
      let url = null;
      try { url = new URL(sub.endpoint); } catch { /* handled below */ }
      const valid = url?.protocol === 'https:' && !url.port && PUSH_HOSTS.some((h) => h.test(url.hostname))
        && typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string';
      if (!valid) throw new HttpError(400, 'invalid_input', 'That is not a valid push subscription.');
      await db.query(
        `INSERT INTO push_subscriptions (endpoint, match_id, game, subscription) VALUES ($1,$2,$3,$4)
         ON CONFLICT (endpoint) DO UPDATE SET match_id = EXCLUDED.match_id, game = EXCLUDED.game, subscription = EXCLUDED.subscription`,
        [sub.endpoint, matchId, game, JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } })]);
    },
    async unsubscribe(endpoint) {
      if (typeof endpoint === 'string') await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
    },
    /** Alerts last for the game a fan signed up during; the demo never ends and must not buzz a phone forever. */
    async wicket(match, ball) {
      await db.query('DELETE FROM push_subscriptions WHERE match_id = $1 AND game < $2', [match.id, ball.game]);
      const rows = await db.query('SELECT endpoint, subscription FROM push_subscriptions WHERE match_id = $1', [match.id]);
      const payload = JSON.stringify({
        title: `WICKET! ${ball.wicket.player}`,
        body: `${ball.wicket.kind}, ${ball.score.battingTeam} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs} ov)`,
        tag: `wicket-${match.id}`, url: '/',
      });
      for (let i = 0; i < rows.length; i += 50) {
        await Promise.all(rows.slice(i, i + 50).map(async ({ endpoint, subscription }) => {
          try { await webpush.sendNotification(subscription, payload, options); }
          catch (err) {
            if (err.statusCode === 404 || err.statusCode === 410) await this.unsubscribe(endpoint);
            else console.error('[push]', err.statusCode ?? '', err.message);
          }
        }));
      }
    },
  };
}
