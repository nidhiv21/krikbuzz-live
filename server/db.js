import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, teams JSONB NOT NULL, overs INT NOT NULL, auto BOOLEAN NOT NULL,
  seq INT NOT NULL DEFAULT 0, state JSONB, lease_owner TEXT, lease_until TIMESTAMPTZ);

CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL REFERENCES matches(id), seq INT NOT NULL, game INT NOT NULL, innings INT NOT NULL,
  over_no INT NOT NULL, data JSONB NOT NULL, commentary TEXT, commentary_source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (match_id, seq));
CREATE INDEX IF NOT EXISTS balls_by_game ON balls (match_id, game, seq);

CREATE TABLE IF NOT EXISTS predictions (
  match_id TEXT NOT NULL REFERENCES matches(id), game INT NOT NULL,
  innings INT NOT NULL CHECK (innings IN (1,2)), over_no INT NOT NULL CHECK (over_no > 0),
  user_id TEXT NOT NULL REFERENCES users(id), bucket TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','scored','void')),
  actual_runs INT, points INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game, innings, over_no, user_id));
CREATE INDEX IF NOT EXISTS predictions_by_user ON predictions (match_id, user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS chat_by_match ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL REFERENCES matches(id), game INT NOT NULL, innings INT NOT NULL, data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (match_id, game, innings));

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), game INT NOT NULL,
  subscription JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
`;

/**
 * Same Postgres SQL everywhere: a real server when DATABASE_URL is set, otherwise PGlite
 * (Postgres compiled to WASM) in a local folder or in memory. Returns { query, tx, close }.
 */
export async function openDb({ databaseUrl, dataDir, poolSize = 10 }) {
  const db = databaseUrl ? await openPg(databaseUrl, poolSize) : await openPglite(dataDir);
  await db.migrate();
  return db;
}

async function openPg(url, poolSize) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: poolSize, connectionTimeoutMillis: 10_000 });
  pool.on('error', (err) => console.error('[db] idle connection error', err.message));
  const rows = (client) => async (text, params) => (await client.query(text, params)).rows;
  async function tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(rows(client));
      await client.query('COMMIT');
      client.release();
      return out;
    } catch (err) {
      let broken = false;
      await client.query('ROLLBACK').catch(() => { broken = true; });
      client.release(broken);
      throw err;
    }
  }
  return {
    query: rows(pool), tx, close: () => pool.end(),
    // Two instances may boot together, so only one may run the DDL at a time.
    migrate: () => tx(async (q) => { await q('SELECT pg_advisory_xact_lock(724001)'); await q(SCHEMA); }),
  };
}

async function openPglite(dataDir) {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dataDir !== 'memory://') await mkdir(path.dirname(path.resolve(dataDir)), { recursive: true });
  const lite = await PGlite.create(dataDir);
  return {
    query: async (text, params) => (await lite.query(text, params)).rows,
    tx: (fn) => lite.transaction((t) => fn(async (text, params) => (await t.query(text, params)).rows)),
    close: () => lite.close(),
    migrate: () => lite.exec(SCHEMA),
  };
}
