// The cricket rules, as a pure reducer: state + ball -> state.
// Server, browser and tests all import this file, so there is exactly one definition of the score.

export const BUCKETS = ['0-5', '6-10', '11+'];
export const POINTS_EXACT = 10;
export const POINTS_ADJACENT = 3;

export const bucketFor = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

export function pointsFor(bucket, runs) {
  const distance = Math.abs(BUCKETS.indexOf(bucket) - BUCKETS.indexOf(bucketFor(runs)));
  return distance === 0 ? POINTS_EXACT : distance === 1 ? POINTS_ADJACENT : 0;
}

/** 27 legal balls -> "4.3" */
export const oversText = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

/** Runs per six legal balls, rounded to 2 places. */
export const runRate = (runs, legalBalls) =>
  legalBalls ? Math.round((runs * 600) / legalBalls) / 100 : 0;

function newInnings(match, number, battingTeam, target = null) {
  const order = match.teams[battingTeam].players.map((p) => p.name);
  return {
    number, battingTeam, bowlingTeam: 1 - battingTeam, target,
    runs: 0, wickets: 0, legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
    batters: [newBatter(order[0]), newBatter(order[1])],
    bowlers: [], overs: [], fow: [],
    striker: order[0], nonStriker: order[1], nextIn: 2,
    partnership: { runs: 0, balls: 0 },
    freeHit: false, complete: false,
  };
}
const newBatter = (name) => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });

export function newGame(match, game, previous = null) {
  // The side batting first alternates from game to game.
  return {
    game, status: 'live', current: 1, result: null, previous,
    innings: [newInnings(match, 1, (game - 1) % 2)],
  };
}

export const currentInnings = (state) => state.innings[state.current - 1];

/** The state the next ball is bowled in: rolls over to innings 2 or to a new game when due. */
export function rollForward(match, state) {
  if (!state) return newGame(match, 1);
  if (state.status === 'complete') {
    return newGame(match, state.game + 1, { game: state.game, result: state.result });
  }
  const inn = currentInnings(state);
  if (!inn.complete) return state;
  return {
    ...state, current: 2,
    innings: [inn, newInnings(match, 2, inn.bowlingTeam, inn.runs + 1)],
  };
}

export const hasOverStarted = (state, innings, over) => {
  const inn = state.innings[innings - 1];
  return Boolean(inn && (inn.complete || over <= inn.overs.length));
};

/** The over fans can predict now: the first one with no ball bowled in it. */
export function nextOver(match, state) {
  if (!state) return { game: 1, innings: 1, over: 1 };
  if (state.status === 'complete') return { game: state.game + 1, innings: 1, over: 1 };
  const inn = currentInnings(state);
  const over = inn.overs.length + 1;
  if (!inn.complete && over <= match.overs) return { game: state.game, innings: state.current, over };
  return state.current === 1
    ? { game: state.game, innings: 2, over: 1 }
    : { game: state.game + 1, innings: 1, over: 1 };
}

/** Number of the over the next ball belongs to (1-based). */
export const currentOver = (inn) => Math.floor(inn.legalBalls / 6) + 1;

/**
 * Turn a delivery ({ bowler, batRuns, extra, wicket }) into a complete, self-describing ball.
 * `runs` is everything the ball added to the team total.
 */
export function describeBall(match, state, delivery) {
  const inn = currentInnings(state);
  const { bowler, batRuns = 0, extra = null, wicket = null } = delivery;
  const legal = extra?.type !== 'wide' && extra?.type !== 'noball';
  const over = currentOver(inn);
  const ball = (inn.legalBalls % 6) + 1;
  return {
    matchId: match.id, game: state.game, innings: state.current,
    over, ball, label: `${over - 1}.${ball}`,
    battingTeam: match.teams[inn.battingTeam].short,
    batter: inn.striker, nonStriker: inn.nonStriker, bowler,
    batRuns, extra, runs: batRuns + (extra?.runs ?? 0),
    boundary: batRuns === 4 || batRuns === 6 ? batRuns : null,
    legal, freeHit: inn.freeHit, wicket,
  };
}

/** Short symbol for the over strip: 0-6, W, 1wd, 2nb, 4b, 1lb. */
export function ballSymbol(ball) {
  if (ball.wicket) return ball.runs ? `W+${ball.runs}` : 'W';
  const suffix = { wide: 'wd', noball: 'nb', bye: 'b', legbye: 'lb' }[ball.extra?.type] ?? '';
  return `${ball.runs}${suffix}`;
}

/** Pure by default. `inPlace` lets a caller that owns the state fold many balls without a copy per ball. */
export function applyBall(match, prevState, ball, { inPlace = false } = {}) {
  let state = prevState;
  if (!state || ball.game > state.game) {
    const previous = state?.status === 'complete' ? { game: state.game, result: state.result } : null;
    state = newGame(match, ball.game, previous);
  } else if (ball.innings > state.current) state = rollForward(match, state);
  if (!inPlace) state = structuredClone(state);

  const inn = currentInnings(state);
  const batter = inn.batters.find((b) => b.name === ball.batter);
  let bowler = inn.bowlers.find((b) => b.name === ball.bowler);
  if (!bowler) {
    bowler = { name: ball.bowler, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, wides: 0, noBalls: 0 };
    inn.bowlers.push(bowler);
  }
  let over = inn.overs[inn.overs.length - 1];
  if (!over || over.over !== ball.over) {
    over = { over: ball.over, bowler: ball.bowler, runs: 0, conceded: 0, wickets: 0, balls: [], complete: false };
    inn.overs.push(over);
  }

  const kind = ball.extra?.type;
  const extraRuns = ball.extra?.runs ?? 0;
  const isBye = kind === 'bye' || kind === 'legbye';

  inn.runs += ball.runs;
  over.runs += ball.runs;
  over.balls.push(ballSymbol(ball));
  inn.partnership.runs += ball.runs;

  batter.runs += ball.batRuns;
  if (ball.batRuns === 4) batter.fours++;
  if (ball.batRuns === 6) batter.sixes++;
  if (kind !== 'wide') { batter.balls++; inn.partnership.balls++; } // a no-ball counts as faced, a wide does not

  const conceded = ball.batRuns + (isBye ? 0 : extraRuns); // byes and leg byes are not the bowler's
  bowler.runs += conceded;
  over.conceded += conceded;

  if (extraRuns) {
    inn.extras[{ wide: 'wides', noball: 'noBalls', bye: 'byes', legbye: 'legByes' }[kind]] += extraRuns;
    inn.extras.total += extraRuns;
  }
  if (kind === 'wide') bowler.wides += extraRuns;
  if (kind === 'noball') bowler.noBalls += 1;

  if (ball.legal) { inn.legalBalls++; bowler.legalBalls++; }
  inn.freeHit = kind === 'noball' || (inn.freeHit && kind === 'wide');

  // Strike changes on the runs physically run (the penalty run of a wide or no-ball is not run).
  const run = ball.batRuns + (isBye ? extraRuns : kind === 'wide' ? extraRuns - 1 : 0);
  if (run % 2 === 1) swapStrike(inn);

  if (ball.wicket) {
    inn.wickets++;
    over.wickets++;
    if (ball.wicket.kind !== 'run out') bowler.wickets++;
    inn.batters.find((b) => b.name === ball.wicket.player).out = howOut(ball);
    inn.fow.push({ wicket: inn.wickets, runs: inn.runs, overs: oversText(inn.legalBalls), player: ball.wicket.player });
    inn.partnership = { runs: 0, balls: 0 };
    const next = match.teams[inn.battingTeam].players[inn.nextIn]?.name;
    if (next && inn.wickets < 10) {
      inn.batters.push(newBatter(next));
      inn.nextIn++;
      if (inn.striker === ball.wicket.player) inn.striker = next;
      else inn.nonStriker = next;
    }
  }

  const overDone = ball.legal && inn.legalBalls % 6 === 0;
  if (overDone) {
    over.complete = true;
    if (over.conceded === 0) bowler.maidens++;
    swapStrike(inn);
  }

  const chased = inn.target !== null && inn.runs >= inn.target;
  if (inn.wickets === 10 || inn.legalBalls === match.overs * 6 || chased) {
    inn.complete = true;
    over.complete = true; // an over cut short by the end of the innings still counts as finished
    if (state.current === 2) {
      state.status = 'complete';
      state.result = resultText(match, state);
    }
  }
  return state;
}

const swapStrike = (inn) => { [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker]; };

export function howOut({ wicket, bowler }) {
  switch (wicket.kind) {
    case 'caught': return wicket.fielder === bowler ? `c & b ${bowler}` : `c ${wicket.fielder} b ${bowler}`;
    case 'stumped': return `st ${wicket.fielder} b ${bowler}`;
    case 'lbw': return `lbw b ${bowler}`;
    case 'run out': return `run out (${wicket.fielder})`;
    default: return `b ${bowler}`;
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function resultText(match, state) {
  const [first, second] = state.innings;
  if (second.runs >= second.target) {
    return `${match.teams[second.battingTeam].name} won by ${plural(10 - second.wickets, 'wicket')}`;
  }
  if (second.runs === first.runs) return 'Match tied';
  return `${match.teams[first.battingTeam].name} won by ${plural(first.runs - second.runs, 'run')}`;
}

/** Headline numbers sent with every ball. */
export function scoreOf(match, state) {
  const inn = currentInnings(state);
  const ballsLeft = match.overs * 6 - inn.legalBalls;
  const need = inn.target === null ? null : Math.max(0, inn.target - inn.runs);
  return {
    battingTeam: match.teams[inn.battingTeam].short,
    runs: inn.runs, wickets: inn.wickets, legalBalls: inn.legalBalls,
    overs: oversText(inn.legalBalls), runRate: runRate(inn.runs, inn.legalBalls),
    target: inn.target, need, ballsLeft,
    requiredRate: need && ballsLeft ? runRate(need, ballsLeft) : null,
    inningsComplete: inn.complete, result: state.result,
  };
}
