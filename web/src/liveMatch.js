import { useEffect, useState, useSyncExternalStore } from 'react';
import { applyBall } from '../../shared/cricket.js';
import { api } from './api.js';

const KEEP_BALLS = 150;
const KEEP_CHAT = 100;
const SILENCE_MS = 12_000; // a live match is never quiet this long, so the connection must be dead

/**
 * The live feed for one match. Holds the last seq it has applied and never applies a ball out of order:
 * after any break it reconnects with ?since=<seq> and the server replays what was missed.
 */
export class LiveMatch {
  constructor(matchId) {
    this.matchId = matchId;
    this.listeners = new Set();
    this.attempts = 0;
    const saved = readSaved(matchId);
    this.view = {
      phase: saved ? 'stale' : 'loading', connection: 'connecting', match: null, teams: null, state: null, seq: 0, balls: [], viewers: 0,
      chat: null, leaderboard: null, summaries: [], lastOver: null, missed: 0, error: null, savedAt: null, ...saved,
    };
  }

  subscribe = (fn) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  getView = () => this.view;
  set(patch) {
    this.view = { ...this.view, ...patch };
    // Replays arrive as a burst: render once per burst, not once per ball.
    this.pending ??= setTimeout(() => { this.pending = null; this.listeners.forEach((fn) => fn()); }, 16);
  }

  start() {
    this.stopped = false;
    this.wake = () => { if (document.visibilityState === 'visible' && this.ws?.readyState !== WebSocket.OPEN) this.connect(); else this.save(); };
    this.offline = () => { this.set({ connection: 'offline' }); this.ws?.close(); };
    addEventListener('online', this.wake);
    addEventListener('offline', this.offline);
    document.addEventListener('visibilitychange', this.wake);
    this.saver = setInterval(() => this.save(), 5000);
    this.connect();
  }
  stop() {
    this.stopped = true;
    removeEventListener('online', this.wake);
    removeEventListener('offline', this.offline);
    document.removeEventListener('visibilitychange', this.wake);
    clearInterval(this.saver);
    this.dropSocket();
    this.save();
  }
  dropSocket() {
    clearTimeout(this.retry);
    clearTimeout(this.silence);
    const old = this.ws;
    this.ws = null;
    old?.close();
  }

  async connect({ fresh = false } = {}) {
    this.dropSocket();
    const attempt = (this.attempt = Symbol());
    try {
      if (fresh || !this.fetched) {
        const snap = await api(`/matches/${this.matchId}`);
        if (this.stopped || attempt !== this.attempt) return;
        this.fetched = true;
        this.set({ phase: 'ready', error: null, match: snap.match, teams: snap.teams, state: snap.state, seq: snap.seq, balls: snap.recentBalls, viewers: snap.viewers, savedAt: Date.now() });
        this.loadExtras();
      }
      this.open();
    } catch (err) {
      if (this.stopped || attempt !== this.attempt) return;
      if (err.status === 404) return this.set({ phase: 'missing', error: err.message });
      this.set({ error: err.message, phase: this.view.state ? 'stale' : 'error', connection: navigator.onLine ? 'reconnecting' : 'offline' });
      this.retryLater();
    }
  }

  /** What the socket does not replay: chat, leaderboard and summaries. */
  loadExtras() {
    const quiet = (p) => p.catch(() => null);
    quiet(api(`/matches/${this.matchId}/chat`)).then((r) => this.set({ chat: r?.messages ?? this.view.chat ?? [] }));
    quiet(api(`/matches/${this.matchId}/leaderboard`)).then((r) => r && this.set({ leaderboard: r.leaderboard }));
    quiet(api(`/matches/${this.matchId}/summaries`)).then((r) => r && this.set({ summaries: r.summaries }));
  }

  open() {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=${encodeURIComponent(this.matchId)}&since=${this.view.seq}`);
    this.ws = ws;
    ws.onmessage = (event) => { if (this.ws === ws) { this.listen(); this.receive(JSON.parse(event.data)); } };
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return;
      this.set({ connection: navigator.onLine ? 'reconnecting' : 'offline' });
      this.retryLater();
    };
    this.listen();
  }
  listen() {
    clearTimeout(this.silence);
    if (this.view.match?.alwaysLive) this.silence = setTimeout(() => { this.set({ connection: 'reconnecting' }); this.connect(); }, SILENCE_MS);
  }
  retryLater() {
    clearTimeout(this.retry);
    // Random spread, so a server restart is not followed by every fan reconnecting at the same moment.
    const wait = Math.min(10_000, 400 * 2 ** this.attempts++) * (0.5 + Math.random());
    this.retry = setTimeout(() => this.connect(), wait);
  }

  receive(message) {
    const { view } = this;
    switch (message.type) {
      case 'hello': {
        if (message.lastSeq < view.seq) return this.connect({ fresh: true }); // the server's data was reset
        const missed = message.lastSeq - view.seq;
        if (this.attempts || this.wasOpen) this.loadExtras();
        this.set({ connection: 'live', phase: 'ready', error: null, viewers: message.viewers, missed: this.wasOpen ? missed : 0 });
        if (this.wasOpen && missed) { clearTimeout(this.missedTimer); this.missedTimer = setTimeout(() => this.set({ missed: 0 }), 6000); }
        this.attempts = 0;
        this.wasOpen = true;
        return;
      }
      case 'ball': {
        if (message.seq <= view.seq) return;
        if (message.seq !== view.seq + 1) return this.connect(); // never skip: ask again from the last good ball
        const { type, ...ball } = message;
        this.set({ state: applyBall({ ...view.match, teams: view.teams }, view.state, ball), seq: ball.seq, balls: [...view.balls, ball].slice(-KEEP_BALLS), savedAt: Date.now() });
        return;
      }
      case 'commentary':
        return this.set({ balls: view.balls.map((b) => (b.seq === message.seq ? { ...b, commentary: message.text, commentarySource: message.source } : b)) });
      case 'presence': return this.set({ viewers: message.viewers });
      case 'leaderboard': return this.set({ leaderboard: message.leaderboard, lastOver: message.over });
      case 'summary': return this.set({ summaries: [message.summary, ...view.summaries].slice(0, 4) });
      case 'chat': return this.addChat(message.message);
    }
  }
  addChat(message) {
    const chat = this.view.chat ?? [];
    if (!chat.some((m) => m.id === message.id)) this.set({ chat: [...chat, message].slice(-KEEP_CHAT) });
  }

  save() {
    const { match, teams, state, seq, balls, summaries, savedAt } = this.view;
    if (!state) return;
    try { localStorage.setItem(`krikbuzz.match.${this.matchId}`, JSON.stringify({ match, teams, state, seq, balls: balls.slice(-40), summaries, savedAt })); } catch { /* storage full or blocked */ }
  }
}

function readSaved(matchId) {
  try { return JSON.parse(localStorage.getItem(`krikbuzz.match.${matchId}`)); } catch { return null; }
}

export function useLiveMatch(matchId) {
  const [live, setLive] = useState(() => new LiveMatch(matchId));
  useEffect(() => {
    const current = live.matchId === matchId ? live : new LiveMatch(matchId);
    if (current !== live) setLive(current);
    current.start();
    return () => current.stop();
  }, [matchId]);
  return [useSyncExternalStore(live.subscribe, live.getView), live];
}
