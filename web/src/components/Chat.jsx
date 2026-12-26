import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function Chat({ view, live, matchId, user, needLogin }) {
  const { chat } = view;
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const list = useRef(null), input = useRef(null), pinned = useRef(true);

  useLayoutEffect(() => { if (pinned.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [chat]);
  useEffect(() => {
    if (!cooldown) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function send(e) {
    e.preventDefault();
    if (!text.trim() || busy || cooldown) return;
    setBusy(true);
    setError('');
    try {
      const { message } = await api(`/matches/${matchId}/chat`, { method: 'POST', body: { text } });
      pinned.current = true;
      live.addChat(message);
      setText('');
    } catch (err) {
      setError(err.status === 429 ? 'You can send 5 messages every 10 seconds.' : err.message);
      if (err.status === 429) setCooldown(err.body?.retryAfter ?? 5);
    }
    setBusy(false);
    input.current?.focus();
  }

  return (
    <div className="chat">
      <div className="messages" ref={list} role="log" aria-label="Fan chat" tabIndex={0}
        onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {chat === null ? [1, 2, 3].map((i) => <div key={i} className="skeleton" />)
          : chat.length === 0 ? <p className="empty">Quiet in the stands. Say something about the match.</p>
          : chat.map((m) => (
            <p key={m.id} className={m.userId === user?.id ? 'msg mine' : 'msg'}>
              <span className="from">{m.name}{m.role === 'admin' && ' (admin)'} <time dateTime={m.createdAt}>{time(m.createdAt)}</time></span>
              <span className="said">{m.text}</span>
            </p>
          ))}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {user ? (
        <form className="compose" onSubmit={send}>
          <label className="sr-only" htmlFor="chat-text">Message</label>
          <input id="chat-text" ref={input} value={text} maxLength={280} autoComplete="off" placeholder="Message the stands" onChange={(e) => setText(e.target.value)} aria-invalid={Boolean(error)} />
          <button type="submit" disabled={!text.trim() || busy || cooldown > 0}>{cooldown ? `Wait ${cooldown}s` : 'Send'}</button>
        </form>
      ) : <button type="button" className="primary" onClick={needLogin}>Log in to chat</button>}
    </div>
  );
}
