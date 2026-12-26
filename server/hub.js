import { WebSocketServer } from 'ws';
import { applyBall } from '../shared/cricket.js';

const RING_SIZE = 3000;            // balls kept in memory per match, already serialised
const PAGE = 500;                  // balls per database page when a fan is further behind than the ring
const MAX_BUFFERED = 4 * 1024 * 1024; // a client this far behind is dropped; it reconnects with its last seq
const HEARTBEAT_MS = 25_000;

const ballMessage = (ball) => JSON.stringify({ type: 'ball', ...ball });

/**
 * One match on one instance: the last few thousand balls, the live score, and the connected fans.
 * Invariant: every client in `clients` has been sent every ball up to `last`, in order, once.
 */
class Room {
  constructor(match, loadBalls) {
    this.match = match;
    this.loadBalls = loadBalls;
    this.ring = [];
    this.last = 0;
    this.state = null;
    this.clients = new Set();
    this.filling = null;
    this.viewersElsewhere = new Map();
  }

  /** Accept a ball from this instance or another. Order and completeness are restored here. */
  ingest(ball) {
    if (ball.seq <= this.last) return;
    if (ball.seq === this.last + 1 && !this.filling) this.append(ball);
    else this.fill();
  }

  /** Read whatever we are missing from the database, which is the source of truth. */
  fill() {
    this.refill = true;
    this.filling ??= (async () => {
      try {
        while (this.refill) {
          this.refill = false;
          let page;
          do {
            page = await this.loadBalls(this.match.id, this.last, PAGE);
            for (const ball of page) if (ball.seq > this.last) this.append(ball);
          } while (page.length === PAGE);
        }
      } catch (err) {
        console.error('[hub] fill failed', err.message);
      } finally {
        this.filling = null;
      }
    })();
    return this.filling;
  }

  append(ball) {
    this.state = applyBall(this.match, this.state, ball);
    this.last = ball.seq;
    const json = ballMessage(ball);
    this.ring.push({ seq: ball.seq, ball, json });
    if (this.ring.length > RING_SIZE * 1.1) this.ring.splice(0, this.ring.length - RING_SIZE);
    this.broadcast(json);
  }

  setCommentary({ seq, text, source }) {
    const entry = this.ring[seq - (this.ring[0]?.seq ?? 0)];
    if (entry?.seq === seq) {
      entry.ball = { ...entry.ball, commentary: text, commentarySource: source };
      entry.json = ballMessage(entry.ball);
    }
  }

  broadcast(json) {
    const frame = Buffer.from(json); // encoded once, shared by every socket
    for (const ws of this.clients) {
      if (ws.bufferedAmount > MAX_BUFFERED) ws.terminate();
      else ws.send(frame, { binary: false });
    }
  }

  /**
   * Replay, then go live. The final step (send the rest of the ring, join `clients`) is synchronous,
   * so no ball can be appended between "last missed ball" and "first live ball".
   */
  async attach(ws, since) {
    let cursor = since === null ? this.last : Math.min(since, this.last);
    ws.send(JSON.stringify({ type: 'hello', matchId: this.match.id, lastSeq: this.last, since: cursor, viewers: this.viewers() + 1 }));
    while (ws.readyState === ws.OPEN) {
      const oldest = this.ring[0]?.seq ?? this.last + 1;
      if (cursor >= oldest - 1) {
        for (const entry of this.ring.slice(cursor - oldest + 1)) ws.send(entry.json);
        this.clients.add(ws);
        return;
      }
      const page = await this.loadBalls(this.match.id, cursor, PAGE);
      if (!page.length) { cursor = oldest - 1; continue; } // older balls were pruned
      for (const ball of page) ws.send(ballMessage(ball));
      cursor = page[page.length - 1].seq;
      while (ws.bufferedAmount > MAX_BUFFERED / 4 && ws.readyState === ws.OPEN) await new Promise((r) => setTimeout(r, 20));
    }
  }

  viewers() {
    const fresh = Date.now() - 15_000;
    let total = this.clients.size;
    for (const { count, at } of this.viewersElsewhere.values()) if (at > fresh) total += count;
    return total;
  }

  recent(count) {
    return count > 0 ? this.ring.slice(-count).map((e) => e.ball) : [];
  }
}

export function createHub({ server, bus, instanceId, getMatch, loadBalls, loadState }) {
  const rooms = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });

  function room(matchId) {
    if (!rooms.has(matchId)) {
      const opening = (async () => {
        const match = await getMatch(matchId);
        if (!match) return null;
        const created = new Room(match, loadBalls);
        const { state, seq } = await loadState(matchId);
        const balls = await loadBalls(matchId, Math.max(0, seq - RING_SIZE), RING_SIZE);
        created.ring = balls.filter((b) => b.seq <= seq).map((ball) => ({ seq: ball.seq, ball, json: ballMessage(ball) }));
        created.state = state;
        created.last = seq;
        return created;
      })();
      rooms.set(matchId, opening);
      opening.then((r) => r ?? rooms.delete(matchId), () => rooms.delete(matchId));
    }
    return rooms.get(matchId);
  }
  const eachRoom = async (fn) => {
    for (const pending of rooms.values()) { const r = await pending.catch(() => null); if (r) fn(r); }
  };

  async function deliver(event) {
    const r = await room(event.matchId);
    if (!r) return;
    if (event.type === 'ball') return r.ingest(event.ball);
    if (event.type === 'viewers') { r.viewersElsewhere.set(event.instanceId, { count: event.count, at: Date.now() }); return; }
    if (event.type === 'commentary') r.setCommentary(event);
    r.broadcast(JSON.stringify(event));
  }
  bus.subscribe((event) => deliver(event).catch((err) => console.error('[hub]', err.message)));

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return socket.destroy(); }
    if (url.pathname !== '/ws') return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, url.searchParams));
  });

  async function connect(ws, params) {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    try {
      const raw = params.get('since');
      if (raw && !/^\d{1,15}$/.test(raw)) return ws.close(4400, 'since must be a non-negative integer');
      const r = await room(params.get('matchId') ?? '');
      if (!r) return ws.close(4404, 'unknown match');
      ws.on('close', () => r.clients.delete(ws));
      await r.attach(ws, raw ? Number(raw) : null);
    } catch (err) {
      console.error('[hub] connect failed', err.message);
      ws.close(1011, 'try again');
    }
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);

  const presence = setInterval(() => eachRoom((r) => {
    if (bus.redis) bus.publish({ type: 'viewers', matchId: r.match.id, instanceId, count: r.clients.size });
    const viewers = r.viewers();
    if (viewers !== r.lastViewers) { r.lastViewers = viewers; r.broadcast(JSON.stringify({ type: 'presence', matchId: r.match.id, viewers })); }
  }), 5000);

  // Redis pub/sub is fire-and-forget. If it drops a ball, or is down, this still delivers it from the database.
  const safetyNet = bus.redis ? setInterval(() => eachRoom((r) => r.fill()), 1000) : null;

  return {
    room,
    /** Deliver to local fans now, then tell the other instances. */
    async publish(event) {
      await deliver(event);
      bus.publish(event);
    },
    close() {
      for (const t of [heartbeat, presence, safetyNet]) clearInterval(t);
      for (const ws of wss.clients) ws.close(1012, 'restarting');
      setTimeout(() => { for (const ws of wss.clients) ws.terminate(); }, 300).unref();
    },
  };
}
