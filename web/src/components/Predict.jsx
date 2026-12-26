import { useCallback, useEffect, useState } from 'react';
import { BUCKETS, currentInnings, nextOver } from '../../../shared/cricket.js';
import { api } from '../api.js';

const same = (a, b) => a.game === b.game && a.innings === b.innings && a.over === b.over;

function lockText(state) {
  if (!state) return 'Locks with the first ball';
  const inn = currentInnings(state);
  const over = inn.overs.at(-1);
  if (inn.complete || over.complete) return 'Locks with the next ball';
  const left = 6 - (inn.legalBalls % 6);
  return `Locks in ${left} ${left === 1 ? 'ball' : 'balls'}`;
}

export default function Predict({ view, matchId, user, needLogin }) {
  const { state, match, leaderboard, lastOver } = view;
  const [mine, setMine] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');

  const refresh = useCallback(() => {
    if (!user) return setMine(null);
    api(`/matches/${matchId}/predictions/me`).then(setMine).catch(() => setMine((m) => m ?? { predictions: [], points: 0, rank: null }));
  }, [matchId, user?.id]);
  useEffect(refresh, [refresh]);
  // Refetch only when an over I predicted has just been scored.
  useEffect(() => { if (lastOver && mine?.predictions.some((p) => p.status === 'open')) refresh(); }, [lastOver]);

  if (view.phase === 'loading') return <div aria-busy="true"><div className="skeleton tall" /><div className="skeleton" /></div>;
  if (!match) return <p className="empty">Predictions open when the match loads.</p>;

  const next = nextOver(match, state);
  const teamIndex = next.game === (state?.game ?? 1)
    ? state?.innings[next.innings - 1]?.battingTeam ?? (state ? 1 - state.innings[0].battingTeam : 0)
    : next.innings === 1 ? (next.game - 1) % 2 : next.game % 2;
  const placed = mine?.predictions.find((p) => same(p, next));
  const scored = mine?.predictions.filter((p) => p.status !== 'open').slice(0, 6) ?? [];
  const waiting = mine?.predictions.filter((p) => p.status === 'open' && !same(p, next)) ?? [];

  async function choose(bucket) {
    if (!user) return needLogin();
    setBusy(bucket);
    setError('');
    try {
      const { prediction } = await api(`/matches/${matchId}/predictions`, { method: 'POST', body: { ...next, bucket } });
      setMine((m) => ({ points: 0, rank: null, ...m, predictions: [prediction, ...(m?.predictions ?? [])] }));
    } catch (err) { setError(err.message); }
    setBusy(null);
  }

  return (
    <div className="predict">
      <section aria-labelledby="predict-title">
        <h3 id="predict-title">Runs in {view.teams[teamIndex].short}'s over {next.over}?</h3>
        <p className="lock" role="status">{placed ? `You said ${placed.bucket}. Good luck.` : lockText(state)}</p>
        <div className="buckets" role="group" aria-labelledby="predict-title">
          {BUCKETS.map((b) => (
            <button key={b} type="button" aria-pressed={placed?.bucket === b} disabled={Boolean(placed) || busy !== null || view.connection !== 'live'} onClick={() => choose(b)}>
              <b>{b}</b><span>runs</span>
            </button>
          ))}
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        <p className="hint">Right bucket 10 points, one bucket away 3. Extras count.{!user && ' Log in to play.'}</p>
      </section>

      {user && (waiting.length > 0 || scored.length > 0) && (
        <section aria-labelledby="mine-title">
          <h3 id="mine-title">Your calls {mine.rank && <small>rank {mine.rank}, {mine.points} points</small>}</h3>
          <ul className="calls">
            {waiting.map((p) => <li key={`${p.game}-${p.innings}-${p.over}`}><span>Over {p.over}: {p.bucket}</span><span>In play</span></li>)}
            {scored.map((p) => <li key={`${p.game}-${p.innings}-${p.over}`}><span>Over {p.over}: {p.bucket}</span><span>{p.status === 'void' ? 'Not bowled' : <>{p.actualRuns} runs <b className={p.points ? 'won' : ''}>+{p.points}</b></>}</span></li>)}
          </ul>
        </section>
      )}

      <section aria-labelledby="board-title">
        <h3 id="board-title">Leaderboard</h3>
        {leaderboard === null ? <div className="skeleton" />
          : leaderboard.length === 0 ? <p className="empty">Nobody is on the board yet. Make the first call.</p>
          : <ol className="leaders">{leaderboard.slice(0, 10).map((r) => (
              <li key={r.userId} className={r.userId === user?.id ? 'me' : ''}><span className="rank">{r.rank}</span><span className="who">{r.name}{r.userId === user?.id && ' (you)'}</span><span className="hits">{r.correct}/{r.predictions} right</span><b>{r.points}</b></li>
            ))}</ol>}
      </section>
    </div>
  );
}
