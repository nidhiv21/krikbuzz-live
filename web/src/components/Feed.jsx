import { useEffect, useState } from 'react';
import { howOut } from '../../../shared/cricket.js';
import { api } from '../api.js';
import { BallChip } from './Scoreboard.jsx';

const surname = (n) => n.split(' ').pop();
function outcome(b) {
  if (b.wicket) return `Out! ${b.wicket.player} ${howOut(b)}`;
  const runs = `${b.runs} ${b.runs === 1 ? 'run' : 'runs'}`;
  const kind = { wide: 'wide', noball: 'no-ball', bye: 'byes', legbye: 'leg byes' }[b.extra?.type];
  if (kind) return `${runs}, ${kind}`;
  return b.boundary === 6 ? 'Six' : b.boundary === 4 ? 'Four' : b.runs ? runs : 'No run';
}

const keyBytes = (base64) => Uint8Array.from(atob(base64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

function WicketAlerts({ matchId, game }) {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [status, setStatus] = useState('off');
  const [note, setNote] = useState('');
  const key = `krikbuzz.alerts.${matchId}`;
  useEffect(() => { setStatus(Number(localStorage.getItem(key)) === game ? 'on' : 'off'); }, [game]);
  if (!supported) return null;

  async function toggle() {
    setNote('');
    const before = status;
    setStatus('busy');
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings.');
      const registration = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error('Alerts are not ready yet. Reload and try again.')), 5000))]);
      let subscription = await registration.pushManager.getSubscription();
      if (before === 'on') {
        if (subscription) await api(`/matches/${matchId}/push`, { method: 'DELETE', body: { endpoint: subscription.endpoint } });
        localStorage.removeItem(key);
        return setStatus('off');
      }
      if (!subscription) {
        const { publicKey } = await api('/push/key');
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      }
      const r = await api(`/matches/${matchId}/push`, { method: 'POST', body: { subscription: subscription.toJSON() } });
      localStorage.setItem(key, r.game);
      setStatus('on');
    } catch (err) { setNote(err.message); setStatus(before === 'on' ? 'on' : 'off'); }
  }
  return (
    <div className="alerts">
      <button type="button" className="quiet" aria-pressed={status === 'on'} disabled={status === 'busy'} onClick={toggle}>
        {status === 'on' ? 'Wicket alerts on for this game' : 'Alert me when a wicket falls'}
      </button>
      {note && <p role="alert" className="error">{note}</p>}
    </div>
  );
}

function Summary({ s }) {
  return (
    <section className="summary" aria-label={`Summary of innings ${s.innings}`}>
      <h3>{s.team} {s.score} <small>({s.overs} ov)</small></h3>
      <p>{s.summary}</p>
      <ul>{s.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
    </section>
  );
}

export default function Feed({ view, matchId }) {
  const { balls, state } = view;
  if (view.phase === 'loading') return <div aria-busy="true">{[1, 2, 3, 4, 5].map((i) => <div key={i} className="skeleton" />)}</div>;
  if (!balls.length) return <p className="empty">No balls yet. Each one appears here the moment it is bowled.</p>;

  const rows = [];
  const newestFirst = [...balls].reverse();
  newestFirst.forEach((b, i) => {
    const older = newestFirst[i + 1];
    if (b.score.inningsComplete) {
      const s = view.summaries.find((x) => x.game === b.game && x.innings === b.innings);
      if (s) rows.push(<li key={`s${b.seq}`}><Summary s={s} /></li>);
    }
    rows.push(
      <li key={b.seq} className={`ball ${b.wicket ? 'is-wicket' : b.boundary ? 'is-boundary' : ''}`}>
        <BallChip ball={b} />
        <div>
          <p className="ball-head"><span className="when">{b.label}</span> {surname(b.bowler)} to {surname(b.batter)}, <strong>{outcome(b)}</strong></p>
          {b.commentary && <p className="line">{b.commentary}{b.commentarySource === 'ai' && <abbr title="Written by AI from this ball's data">AI</abbr>}</p>}
        </div>
      </li>);
    if (older && (older.over !== b.over || older.innings !== b.innings || older.game !== b.game)) {
      rows.push(<li key={`o${older.seq}`} className="over-break"><span>End of over {older.over}</span><span>{older.score.battingTeam} {older.score.runs}/{older.score.wickets}</span></li>);
    }
  });
  return (
    <>
      <WicketAlerts matchId={matchId} game={state?.game} />
      <ol className="feed" reversed aria-label="Ball by ball, newest first">{rows}</ol>
    </>
  );
}
