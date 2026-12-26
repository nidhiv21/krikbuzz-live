import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { currentInnings } from '../../shared/cricket.js';
import { api, loadSession, saveSession } from './api.js';
import { useLiveMatch } from './liveMatch.js';
import AuthDialog from './components/AuthDialog.jsx';
import Ask from './components/Ask.jsx';
import Chat from './components/Chat.jsx';
import Feed from './components/Feed.jsx';
import Predict from './components/Predict.jsx';
import Scoreboard from './components/Scoreboard.jsx';
import Scorecard from './components/Scorecard.jsx';

const matchFromUrl = () => new URLSearchParams(location.search).get('match') || 'demo';

function useWide() {
  const query = '(min-width: 960px)';
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

function Tabs({ label, tabs, className = '' }) {
  const [active, setActive] = useState(tabs[0].id);
  const base = useId();
  const refs = useRef({});
  const current = tabs.find((t) => t.id === active) ?? tabs[0];
  const onKeyDown = (e) => {
    const at = tabs.indexOf(current);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    setActive(next.id);
    refs.current[next.id]?.focus();
  };
  return (
    <div className={`tabs ${className}`}>
      <div role="tablist" aria-label={label} className="tablist" onKeyDown={onKeyDown}>
        {tabs.map((t) => (
          <button key={t.id} role="tab" type="button" id={`${base}-${t.id}`} aria-controls={`${base}-panel`} aria-selected={t === current}
            tabIndex={t === current ? 0 : -1} ref={(el) => { refs.current[t.id] = el; }} onClick={() => setActive(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-${current.id}`} className="panel" key={current.id}>{current.render()}</div>
    </div>
  );
}

/** Speaks only what matters: wickets and the end of an over, not every ball. */
function Announcer({ view }) {
  const [text, setText] = useState('');
  const ball = view.balls.at(-1);
  useEffect(() => {
    if (!ball || view.connection !== 'live') return;
    const { score } = ball;
    const total = `${score.battingTeam} ${score.runs} for ${score.wickets}`;
    if (score.result) setText(score.result);
    else if (ball.wicket) setText(`Wicket. ${ball.wicket.player}, ${ball.wicket.kind}. ${total}.`);
    else if (ball.legal && ball.ball === 6) setText(`End of over ${ball.over}. ${total}.`);
  }, [ball?.seq]);
  return <p className="sr-only" role="status" aria-live="polite">{text}</p>;
}

function AdminBar({ matchId }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const bowl = async (balls) => {
    setBusy(true);
    setNote('');
    try { await api(`/matches/${matchId}/simulate`, { method: 'POST', body: { balls } }); setNote(`Bowled ${balls}.`); }
    catch (err) { setNote(err.message); }
    setBusy(false);
  };
  return (
    <div className="admin" role="group" aria-label="Admin controls">
      <span>Admin</span>
      <button type="button" disabled={busy} onClick={() => bowl(1)}>Bowl 1 ball</button>
      <button type="button" disabled={busy} onClick={() => bowl(6)}>Bowl 6 balls</button>
      <span role="status">{note}</span>
    </div>
  );
}

export default function App() {
  const [matchId, setMatchId] = useState(matchFromUrl);
  const [matches, setMatches] = useState([]);
  const [session, setSession] = useState(loadSession);
  const [authOpen, setAuthOpen] = useState(false);
  const [view, live] = useLiveMatch(matchId);
  const wide = useWide();

  useEffect(() => { api('/matches').then((r) => setMatches(r.matches)).catch(() => {}); }, []);
  useEffect(() => {
    const out = () => { saveSession(null); setSession(null); };
    addEventListener('krikbuzz:logout', out);
    return () => removeEventListener('krikbuzz:logout', out);
  }, []);
  useEffect(() => {
    const inn = view.state && currentInnings(view.state);
    document.title = inn ? `${view.teams[inn.battingTeam].short} ${inn.runs}/${inn.wickets} | Krikbuzz Live` : 'Krikbuzz Live';
  }, [view.seq]);

  const needLogin = useCallback(() => setAuthOpen(true), []);
  const onSession = (s) => { saveSession(s); setSession(s); setAuthOpen(false); };
  const logout = () => { saveSession(null); setSession(null); };
  const choose = (id) => { history.replaceState(null, '', id === 'demo' ? '/' : `/?match=${encodeURIComponent(id)}`); setMatchId(id); };

  const shared = { view, live, matchId, user: session?.user ?? null, needLogin };
  const feed = { id: 'live', label: 'Live', render: () => <Feed {...shared} /> };
  const card = { id: 'card', label: 'Scorecard', render: () => <Scorecard {...shared} /> };
  const predict = { id: 'predict', label: 'Predict', render: () => <Predict {...shared} /> };
  const chat = { id: 'chat', label: 'Chat', render: () => <Chat {...shared} /> };
  const ask = { id: 'ask', label: 'Ask', render: () => <Ask {...shared} /> };

  return (
    <>
      <a className="skip" href="#main">Skip to the match</a>
      <header className="top">
        <h1>Krikbuzz <span>Live</span></h1>
        {matches.length > 1 && (
          <select aria-label="Match" value={matchId} onChange={(e) => choose(e.target.value)}>
            {matches.map((m) => <option key={m.id} value={m.id}>{m.id === 'demo' ? 'Demo match' : m.id === 'exhibition' ? 'Exhibition' : m.title}</option>)}
          </select>
        )}
        {session
          ? <button type="button" className="link" onClick={logout} title={`Logged in as ${session.user.name}`}>Log out</button>
          : <button type="button" className="link" onClick={needLogin}>Log in</button>}
      </header>
      <Scoreboard view={view} onRetry={() => live.connect()} />
      <main id="main" tabIndex={-1}>
        {session?.user.role === 'admin' && <AdminBar matchId={matchId} />}
        {wide
          ? <div className="columns"><Tabs label="Match" tabs={[feed, card]} /><Tabs label="Join in" tabs={[predict, chat, ask]} /></div>
          : <Tabs label="Match sections" className="bottom" tabs={[feed, card, predict, chat, ask]} />}
      </main>
      <Announcer view={view} />
      {authOpen && <AuthDialog onClose={() => setAuthOpen(false)} onSession={onSession} />}
    </>
  );
}
