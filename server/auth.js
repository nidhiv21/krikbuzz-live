import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { HttpError } from './errors.js';

const scryptAsync = promisify(scrypt);
const COST = { N: 16384, r: 8, p: 1 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await scryptAsync(password, salt, 64, COST)).toString('base64')}`;
}
export async function checkPassword(password, stored) {
  const [salt, hash] = stored.split('.').map((s) => Buffer.from(s, 'base64'));
  return timingSafeEqual(await scryptAsync(password, salt, 64, COST), hash);
}

export const TEST_LOGINS = [
  { email: 'fan@krikbuzz.test', password: 'krikbuzz-fan', name: 'Test Fan', role: 'fan' },
  { email: 'reviewer@krikbuzz.test', password: 'krikbuzz-reviewer', name: 'Test Reviewer', role: 'admin' },
];

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
const bad = (message) => new HttpError(400, 'invalid_input', message);

export async function createAuth({ db, config }) {
  // Compared against when the email is unknown, so timing does not reveal which emails exist.
  const decoy = await hashPassword(randomUUID());
  const issue = (user) => ({
    token: jwt.sign({}, config.jwtSecret, { subject: user.id, expiresIn: '7d', algorithm: 'HS256' }),
    user: publicUser(user),
  });

  function credentials(body) {
    const { email, password } = body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') throw bad('Email and password are required.');
    const clean = email.trim().toLowerCase();
    if (clean.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw bad('Enter a valid email address.');
    if (password.length > 200) throw bad('Password is too long.');
    return { email: clean, password };
  }

  if (config.adminEmail && config.adminPassword) {
    await db.query(
      `INSERT INTO users (id, email, name, password_hash, role) VALUES ($1,$2,'Match Admin',$3,'admin')
       ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`,
      [randomUUID(), config.adminEmail.trim().toLowerCase(), await hashPassword(config.adminPassword)]);
  }

  // Public logins for reviewers, listed in the README. Off unless SEED_TEST_LOGINS=true.
  if (config.seedTestLogins) {
    for (const { email, password, name, role } of TEST_LOGINS) {
      await db.query(
        `INSERT INTO users (id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO NOTHING`,
        [randomUUID(), email, name, await hashPassword(password), role]);
    }
  }

  async function userFromRequest(req) {
    const [scheme, token] = (req.get('authorization') ?? '').split(' ');
    if (scheme.toLowerCase() !== 'bearer' || !token) return null;
    let claims;
    try { claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }); } catch { return null; }
    // The role is read from the database on every request, never trusted from the token.
    const [user] = await db.query('SELECT id, email, name, role FROM users WHERE id = $1', [claims.sub]);
    return user ?? null;
  }

  return {
    async signup(body) {
      const { email, password } = credentials(body);
      const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
      if (!name || name.length > 40) throw bad('Enter a name of 1 to 40 characters.');
      if (password.length < 6) throw bad('Password must be at least 6 characters.');
      // Any `role` in the body is ignored: everyone who signs up is a fan.
      const [user] = await db.query(
        `INSERT INTO users (id, email, name, password_hash) VALUES ($1,$2,$3,$4)
         ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`,
        [randomUUID(), email, name, await hashPassword(password)]);
      if (!user) throw new HttpError(409, 'email_taken', 'An account with this email already exists.');
      return issue(user);
    },
    async login(body) {
      const { email, password } = credentials(body);
      const [user] = await db.query('SELECT * FROM users WHERE email = $1', [email]);
      const ok = await checkPassword(password, user?.password_hash ?? decoy);
      if (!user || !ok) throw new HttpError(401, 'bad_credentials', 'Email or password is incorrect.');
      return issue(user);
    },
    optional: async (req, _res, next) => { req.user = await userFromRequest(req); next(); },
    required: async (req, _res, next) => {
      req.user = await userFromRequest(req);
      if (!req.user) throw new HttpError(401, 'unauthenticated', 'Log in to continue.');
      next();
    },
    admin: async (req, _res, next) => {
      req.user = await userFromRequest(req);
      if (!req.user) throw new HttpError(401, 'unauthenticated', 'Log in to continue.');
      if (req.user.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only an admin can do this.');
      next();
    },
  };
}
