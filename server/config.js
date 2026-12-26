import { randomBytes } from 'node:crypto';

const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

const PROVIDERS = [
  ['GEMINI_API_KEY', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-3.5-flash-lite'],
  ['GROQ_API_KEY', 'https://api.groq.com/openai/v1', 'openai/gpt-oss-20b'],
  ['OPENROUTER_API_KEY', 'https://openrouter.ai/api/v1', 'google/gemini-3.5-flash-lite'],
];

function llmConfig(env) {
  const found = PROVIDERS.find(([key]) => env[key]);
  const apiKey = env.LLM_API_KEY || (found && env[found[0]]);
  if (!apiKey) return null;
  return {
    apiKey,
    baseUrl: (env.LLM_BASE_URL || found?.[1] || PROVIDERS[0][1]).replace(/\/$/, ''),
    model: env.LLM_MODEL || found?.[2] || PROVIDERS[0][2],
    reasoningEffort: env.LLM_REASONING_EFFORT ?? 'low',
    // Commentary is the only bulk user of the LLM, so it alone is paced and capped.
    commentaryGapMs: int(env.LLM_COMMENTARY_GAP_MS, 7000),
    commentaryPerDay: int(env.LLM_COMMENTARY_PER_DAY, 5000),
  };
}

export function loadConfig(env = process.env, overrides = {}) {
  const production = env.NODE_ENV === 'production';
  if (production && !env.JWT_SECRET) throw new Error('JWT_SECRET must be set in production');
  // The contract promises a ball at least every 3 seconds, so the interval is capped below that.
  const ballIntervalMs = Math.min(2800, Math.max(50, int(env.BALL_INTERVAL_MS, 2500)));
  return {
    production,
    port: int(env.PORT, 3000),
    jwtSecret: env.JWT_SECRET || randomBytes(32).toString('hex'),
    databaseUrl: env.DATABASE_URL || null,
    poolSize: Math.max(1, int(env.DATABASE_POOL_SIZE, 10)),
    dataDir: env.DATA_DIR || '.data/pg',
    redisUrl: env.REDIS_URL || null,
    adminEmail: env.ADMIN_EMAIL || null,
    adminPassword: env.ADMIN_PASSWORD || null,
    seedTestLogins: env.SEED_TEST_LOGINS === 'true',
    ballIntervalMs,
    demoOvers: Math.max(1, int(env.DEMO_OVERS, 20)),
    demoKeepGames: Math.max(2, int(env.DEMO_KEEP_GAMES, 10)),
    trustProxy: int(env.TRUST_PROXY, production ? 1 : 0),
    llm: llmConfig(env),
    ...overrides,
  };
}
