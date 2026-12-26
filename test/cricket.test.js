import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBall, bucketFor, currentInnings, describeBall, nextOver, oversText, pointsFor, rollForward, runRate, scoreOf } from '../shared/cricket.js';
import { TEAMS } from '../shared/teams.js';
import { simulateBall } from '../server/simulator.js';

const match = { id: 't', overs: 20, teams: TEAMS };
const BOWLER = 'Veer Chauhan';
function play(deliveries, m = match) {
  let state = null;
  for (const d of deliveries) {
    const ready = rollForward(m, state);
    state = applyBall(m, state, describeBall(m, ready, { bowler: BOWLER, ...d }));
  }
  return state;
}
const dot = {}, single = { batRuns: 1 };
const wide = (runs = 1) => ({ extra: { type: 'wide', runs } });
const bowled = (player) => ({ wicket: { kind: 'bowled', player, fielder: null } });

test('overs text and run rate use legal balls only', () => {
  assert.equal(oversText(27), '4.3');
  assert.equal(runRate(45, 27), 10);
  assert.equal(runRate(10, 0), 0);
  const inn = currentInnings(play([dot, wide(), { batRuns: 4, extra: { type: 'noball', runs: 1 } }, single]));
  assert.equal(inn.legalBalls, 2);
  assert.equal(inn.runs, 7);
});

test('a wide is not a ball faced, a no-ball is, and both are charged to the bowler', () => {
  const inn = currentInnings(play([wide(5), { batRuns: 6, extra: { type: 'noball', runs: 1 } }]));
  assert.deepEqual([inn.batters[0].runs, inn.batters[0].balls], [6, 1]);
  assert.equal(inn.bowlers[0].runs, 12);
  assert.equal(inn.bowlers[0].legalBalls, 0);
  assert.equal(inn.freeHit, true);
});

test('byes and leg byes count for the team, not the batter or bowler', () => {
  const inn = currentInnings(play([{ extra: { type: 'bye', runs: 4 } }, { extra: { type: 'legbye', runs: 1 } }]));
  assert.equal(inn.runs, 5);
  assert.equal(inn.bowlers[0].runs, 0);
  assert.equal(inn.batters[0].runs, 0);
  assert.equal(inn.legalBalls, 2);
});

test('strike rotates on odd runs and at the end of the over', () => {
  assert.equal(currentInnings(play([single])).striker, 'Rohan Kulkarni');
  assert.equal(currentInnings(play([wide(1)])).striker, 'Aarav Hegde');
  assert.equal(currentInnings(play([wide(2)])).striker, 'Rohan Kulkarni');
  assert.equal(currentInnings(play(Array(6).fill(dot))).striker, 'Rohan Kulkarni');
  assert.equal(currentInnings(play([...Array(5).fill(dot), single])).striker, 'Aarav Hegde');
});

test('maiden over is credited', () => {
  assert.equal(currentInnings(play(Array(6).fill(dot))).bowlers[0].maidens, 1);
  assert.equal(currentInnings(play([wide(), ...Array(6).fill(dot)])).bowlers[0].maidens, 0);
});

test('a wicket brings in the next batter and a run out is not the bowler\'s', () => {
  const inn = currentInnings(play([bowled('Aarav Hegde'), { wicket: { kind: 'run out', player: 'Rohan Kulkarni', fielder: 'Jai Malhotra' } }]));
  assert.equal(inn.wickets, 2);
  assert.equal(inn.bowlers[0].wickets, 1);
  assert.deepEqual([inn.striker, inn.nonStriker], ['Dev Shenoy', 'Ishaan Bhat']);
  assert.equal(inn.batters[0].out, 'b Veer Chauhan');
});

test('chase ends the moment the target is reached', () => {
  const oneOver = { ...match, overs: 1 };
  const state = play([...Array(6).fill(dot), { batRuns: 1 }], oneOver);
  assert.equal(state.status, 'complete');
  assert.equal(state.result, 'Mumbai Monsoons won by 10 wickets');
  assert.equal(scoreOf(oneOver, state).need, 0);
  assert.equal(play([single, ...Array(5).fill(dot), ...Array(6).fill(dot)], oneOver).result, 'Bengaluru Banyans won by 1 run');
  assert.equal(play(Array(12).fill(dot), oneOver).result, 'Match tied');
});

test('next predictable over', () => {
  const short = { ...match, overs: 2 };
  assert.deepEqual(nextOver(short, null), { game: 1, innings: 1, over: 1 });
  assert.deepEqual(nextOver(short, play([dot], short)), { game: 1, innings: 1, over: 2 });
  assert.deepEqual(nextOver(short, play(Array(6).fill(dot), short)), { game: 1, innings: 1, over: 2 });
  assert.deepEqual(nextOver(short, play(Array(7).fill(dot), short)), { game: 1, innings: 2, over: 1 });
  assert.deepEqual(nextOver(short, play(Array(24).fill(dot), short)), { game: 2, innings: 1, over: 1 });
});

test('prediction buckets and points', () => {
  assert.deepEqual([0, 5, 6, 10, 11, 36].map(bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  assert.equal(pointsFor('6-10', 8), 10);
  assert.equal(pointsFor('0-5', 8), 3);
  assert.equal(pointsFor('11+', 8), 3);
  assert.equal(pointsFor('0-5', 14), 0);
});

test('200 simulated games keep every cricket invariant', () => {
  let seed = 7;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let state = null, balls = [];
  const totals = [];
  while (!state || state.game <= 200) {
    const ball = simulateBall(match, state, rng);
    if (state && ball.game !== state.game) balls = [];
    balls.push(ball);
    state = applyBall(match, state, ball, { inPlace: true });
    const inn = currentInnings(state);
    if (!inn.complete) { assert.notEqual(inn.striker, inn.nonStriker); continue; }
    const own = balls.filter((b) => b.innings === state.current);
    totals.push(inn.runs);
    assert.equal(inn.runs, own.reduce((s, b) => s + b.runs, 0));
    assert.equal(inn.legalBalls, own.filter((b) => b.legal).length);
    assert.equal(inn.wickets, own.filter((b) => b.wicket).length);
    assert.equal(inn.runs, inn.batters.reduce((s, b) => s + b.runs, 0) + inn.extras.total);
    assert.equal(inn.runs, inn.overs.reduce((s, o) => s + o.runs, 0));
    assert.equal(inn.legalBalls, inn.bowlers.reduce((s, b) => s + b.legalBalls, 0));
    assert.ok(inn.legalBalls <= 120 && inn.wickets <= 10);
    inn.overs.forEach((o, i) => i && assert.notEqual(o.bowler, inn.overs[i - 1].bowler));
    assert.ok(inn.bowlers.every((b) => b.legalBalls <= 24), 'four-over limit');
  }
  const avg = totals.reduce((a, b) => a + b) / totals.length;
  assert.ok(avg > 125 && avg < 195, `average total ${avg} looks like T20`);
});

test('folding in place gives the same state as the pure reducer, which never touches its input', () => {
  let pure = null, fast = null;
  for (let i = 0; i < 260; i++) {
    const ball = simulateBall(match, pure);
    const before = JSON.stringify(pure);
    const next = applyBall(match, pure, ball);
    assert.equal(JSON.stringify(pure), before);
    pure = next;
    fast = applyBall(match, fast, ball, { inPlace: true });
  }
  assert.deepEqual(fast, pure);
});
