import { useState } from 'react';
import { oversText, runRate } from '../../../shared/cricket.js';

function Innings({ inn, teams }) {
  const x = inn.extras;
  const yetToBat = teams[inn.battingTeam].players.filter((p) => !inn.batters.some((b) => b.name === p.name)).map((p) => p.name);
  return (
    <>
      <table>
        <caption>Batting</caption>
        <thead><tr><th scope="col">Batter</th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Balls">B</abbr></th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
        <tbody>
          {inn.batters.map((b) => (
            <tr key={b.name}>
              <th scope="row">{b.name}<small>{b.out ?? 'not out'}</small></th>
              <td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.balls ? ((b.runs / b.balls) * 100).toFixed(1) : '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="card-line"><b>Extras {x.total}</b> (wides {x.wides}, no-balls {x.noBalls}, byes {x.byes}, leg byes {x.legByes})</p>
      <p className="card-line"><b>Total {inn.runs}/{inn.wickets}</b> in {oversText(inn.legalBalls)} overs, {runRate(inn.runs, inn.legalBalls).toFixed(2)} an over</p>
      {yetToBat.length > 0 && <p className="card-line"><b>{inn.complete ? 'Did not bat' : 'Yet to bat'}</b> {yetToBat.join(', ')}</p>}
      {inn.fow.length > 0 && <p className="card-line"><b>Fall of wickets</b> {inn.fow.map((w) => `${w.runs}/${w.wicket} (${w.player.split(' ').pop()}, ${w.overs})`).join(', ')}</p>}
      {inn.bowlers.length > 0 && (
        <table>
          <caption>Bowling</caption>
          <thead><tr><th scope="col">Bowler</th><th scope="col"><abbr title="Overs">O</abbr></th><th scope="col"><abbr title="Maidens">M</abbr></th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Wickets">W</abbr></th><th scope="col"><abbr title="Economy">Econ</abbr></th></tr></thead>
          <tbody>
            {inn.bowlers.map((b) => (
              <tr key={b.name}><th scope="row">{b.name}</th><td>{oversText(b.legalBalls)}</td><td>{b.maidens}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{b.legalBalls ? runRate(b.runs, b.legalBalls).toFixed(2) : '-'}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

export default function Scorecard({ view }) {
  const { state, teams } = view;
  const [picked, setPicked] = useState(null);
  if (view.phase === 'loading') return <div aria-busy="true">{[1, 2, 3, 4].map((i) => <div key={i} className="skeleton" />)}</div>;
  if (!state) return <p className="empty">The scorecard starts with the first ball.</p>;
  const number = picked && state.innings[picked - 1] ? picked : state.current;
  return (
    <div className="card">
      {state.innings.length > 1 && (
        <div className="switch" role="group" aria-label="Innings">
          {state.innings.map((i) => <button key={i.number} type="button" aria-pressed={i.number === number} onClick={() => setPicked(i.number)}>{teams[i.battingTeam].short} {i.runs}/{i.wickets}</button>)}
        </div>
      )}
      <Innings inn={state.innings[number - 1]} teams={teams} />
    </div>
  );
}
