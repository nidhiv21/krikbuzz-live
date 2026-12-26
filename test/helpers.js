import { WebSocket } from 'ws';
import { startServer } from '../server/app.js';
import { loadConfig } from '../server/config.js';

export const ADMIN = { email: 'admin@test.local', password: 'test-admin-pass' };

export async function boot(overrides = {}, deps) {
  const config = loadConfig({}, { port: 0, dataDir: 'memory://', adminEmail: ADMIN.email, adminPassword: ADMIN.password, simulator: false, ...overrides });
  const app = await startServer(config, deps);
  return { ...app, ...client(`http://localhost:${app.port}`) };
}

let n = 0;
export function client(base) {
  async function call(method, path, { token, body, raw } = {}) {
    const res = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }
  return {
    base, call,
    get: (path, token) => call('GET', path, { token }),
    post: (path, body, token) => call('POST', path, { body, token }),
    async fan(name = `Fan ${++n}`) {
      const { body } = await call('POST', '/api/auth/signup', { body: { email: `fan${n++}-${Date.now()}@test.local`, password: 'secret-pass', name } });
      return body;
    },
    async admin() { return (await call('POST', '/api/auth/login', { body: ADMIN })).body.token; },
    /** A fan's socket: collects messages, and resolves `until(fn)` as soon as fn(messages) is truthy. */
    socket(since, matchId = 'demo') {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=${matchId}${since === undefined ? '' : `&since=${since}`}`);
      const messages = [], waiting = new Set();
      ws.on('message', (data) => {
        const message = JSON.parse(data);
        message.receivedAt = Date.now();
        messages.push(message);
        for (const w of waiting) w();
      });
      ws.on('error', () => {});
      const until = (fn, ms = 10_000) => new Promise((resolve, reject) => {
        const check = () => { const v = fn(messages); if (v) { clearTimeout(timer); waiting.delete(check); resolve(v); } };
        const timer = setTimeout(() => { waiting.delete(check); reject(new Error('timed out waiting for a message')); }, ms);
        waiting.add(check);
        check();
      });
      return { ws, messages, until, balls: () => messages.filter((m) => m.type === 'ball'), hello: () => until((m) => m.find((x) => x.type === 'hello')), closed: new Promise((r) => ws.on('close', (code) => r(code))) };
    },
  };
}
export const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
