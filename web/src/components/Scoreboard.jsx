import { ballSymbol, currentInnings, oversText, runRate, scoreOf } from '../../../shared/cricket.js';

/** A number shown as hand-hung scoreboard plates. Each plate drops in when its digit changes. */
function Plates({ value, tone }) {
  const digits = String(value).split('');
  return (
    <span className={`plates ${tone ?? ''}`} aria-hidden="true">
      {digits.map((d, i) => <span className="plate" key={`${digits.length - i}-${d}`}>{d}</span>)}
    </span>
  );
}

export function BallChip({ ball, symbol }) {
  const s = symbol ?? ballSymbol(ball);
  const tone = s.startsWith('W') ? 'wicket' : s === '6' ? 'six' : s === '4' ? 'four' : /[a-z]/.test(s) ? 'extra' : s === '0' ? 'dot' : '';
  return <span className={`chip ${tone}`}>{s === '0' ? '•' : s}</span>;
}

const speak = (symbols) => symbols.map((s) => (s === '0' ? 'dot' : s.startsWith('W') ? 'wicket' : s.replace('wd', ' wide').replace('nb', ' no-ball').replace('lb', ' leg bye').replace(/b$/, ' bye'))).join(', ');
const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function Connection({ view }) {
  if (view.phase === 'loading' || view.phase === 'missing') return null;
  if (view.connection === 'live') {
    if (view.missed) return <p className="conn ok" role="status">Caught up on {view.missed} missed {view.missed === 1 ? 'ball' : 'balls'}</p>;
    return <p className="conn"><i className="pulse" aria-hidden="true" />Live, {view.viewers} watching</p>;
  }
  if (view.connection === 'offline') return <p className="conn warn" role="status">Offline. Score as of {view.savedAt ? time(view.savedAt) : 'earlier'}</p>;
  return <p className="conn warn" role="status">{view.connection === 'connecting' ? 'Connecting' : 'Reconnecting'}…</p>;
}

export default function Scoreboard({ view, onRetry }) {
  const { state, teams, match } = view;
  if (view.phase === 'missing') return <section className="board"><p className="board-note">There is no match at this address. <a href="/">Go to the live demo</a></p></section>;
  if (view.phase === 'error') return <section className="board"><p className="board-note" role="alert">{view.error} <button type="button" onClick={onRetry}>Try again</button></p></section>;
  if (view.phase === 'loading') return <section className="board" aria-busy="true"><p className="sr-only">Loading the score</p><div className="skeleton tall" /></section>;
  if (!state) return <section className="board"><p className="board-note">{teams[0].name} v {teams[1].name}. The first ball has not been bowled yet.</p><Connection view={view} /></section>;

  const inn = currentInnings(state);
  const score = scoreOf(match, state);
  const batting = teams[inn.battingTeam];
  const over = inn.overs.at(-1);
  const first = state.current === 2 ? state.innings[0] : null;
  const bowler = over && inn.bowlers.find((b) => b.name === over.bowler);
  const batter = (name) => inn.batters.find((b) => b.name === name);

  return (
    <section className="board" aria-label="Scoreboard">
      <div className="board-in">
        <div className="board-head">
          <h2>{batting.name}</h2>
          <Connection view={view} />
        </div>
        <p className="sr-only">{batting.name} {inn.runs} for {inn.wickets} after {score.overs} overs.</p>
        <div className="figures">
          <div className="total"><Plates value={inn.runs} /><b aria-hidden="true">/</b><Plates value={inn.wickets} tone="red" /></div>
          <dl>
            <div><dt>Overs</dt><dd>{oversText(inn.legalBalls)}<small>/{match.overs}</small></dd></div>
            <div><dt>Run rate</dt><dd>{runRate(inn.runs, inn.legalBalls).toFixed(2)}</dd></div>
            {inn.target !== null && !state.result && <div><dt>Needed</dt><dd>{score.requiredRate?.toFixed(2) ?? '-'}</dd></div>}
          </dl>
        </div>
        <p className="situation">
          {state.result ? <strong>{state.result}</strong>
            : first ? <>Need <strong>{score.need}</strong> off <strong>{score.ballsLeft}</strong>. {teams[first.battingTeam].short} made {first.runs}/{first.wickets}</>
            : inn.complete ? <>Innings over. {teams[inn.bowlingTeam].name} need <strong>{inn.runs + 1}</strong></>
            : state.previous ? <>Batting first. Last game: {state.previous.result}</> : 'Batting first'}
        </p>
        {!inn.complete && (
          <ul className="crease">
            {[inn.striker, inn.nonStriker].map((name, i) => { const b = batter(name); return (
              <li key={name}><span className={i ? '' : 'on-strike'}>{name}{!i && <span className="sr-only"> on strike</span>}</span><b>{b.runs}</b><small>({b.balls})</small></li>
            ); })}
            {bowler && <li className="bowler"><span>{bowler.name}</span><b>{bowler.wickets}/{bowler.runs}</b><small>({oversText(bowler.legalBalls)})</small></li>}
          </ul>
        )}
        {over && (
          <div className="this-over">
            <span>Over {over.over}</span>
            <span className="sr-only">{speak(over.balls)}</span>
            <span className="chips" aria-hidden="true">{over.balls.map((s, i) => <BallChip key={i} symbol={s} />)}</span>
            <span className="over-runs">{over.runs} {over.runs === 1 ? 'run' : 'runs'}</span>
          </div>
        )}
      </div>
    </section>
  );
}
