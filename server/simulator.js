import { currentInnings, currentOver, describeBall, rollForward } from '../shared/cricket.js';

function weighted(rng, table) {
  const total = table.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng() * total;
  for (const [value, w] of table) if ((roll -= w) < 0) return value;
  return table[table.length - 1][0];
}

function pickBowler(match, inn, rng) {
  const over = inn.overs[inn.overs.length - 1];
  if (over && !over.complete) return over.bowler;
  const quota = Math.ceil(match.overs / 5);
  const overs = (name) => inn.overs.filter((o) => o.bowler === name).length;
  const squad = match.teams[inn.bowlingTeam].players.filter((p) => p.bowl > 0);
  const free = squad.filter((p) => p.name !== over?.bowler);
  const fresh = free.filter((p) => overs(p.name) < quota);
  // Leave nobody stranded: whoever has most overs left bowls first when choice gets tight.
  const pool = fresh.length ? fresh : free;
  return weighted(rng, pool.map((p) => [p.name, p.bowl * (1 + 2 * (quota - overs(p.name)))]));
}

/** One plausible T20 delivery for the situation. Pure given `rng`. */
export function nextDelivery(match, state, rng = Math.random) {
  const inn = currentInnings(state);
  const fielding = match.teams[inn.bowlingTeam].players;
  const bowler = pickBowler(match, inn, rng);
  const bat = match.teams[inn.battingTeam].players.find((p) => p.name === inn.striker).bat;
  const bowl = fielding.find((p) => p.name === bowler).bowl;
  const over = currentOver(inn);
  const phase = over > match.overs * 0.8 ? 1.5 : over <= match.overs * 0.3 ? 1.15 : 0.9;
  const attack = (0.55 + bat * 0.6) * phase;

  const extraKind = weighted(rng, [[null, 93.5], ['wide', 3.6], ['noball', 0.7], ['legbye', 1.6], ['bye', 0.6]]);
  if (extraKind === 'wide') return { bowler, extra: { type: 'wide', runs: weighted(rng, [[1, 90], [2, 5], [5, 5]]) } };
  if (extraKind === 'bye' || extraKind === 'legbye') {
    return { bowler, extra: { type: extraKind, runs: weighted(rng, [[1, 80], [2, 8], [4, 12]]) } };
  }

  const wicketWeight = (3.2 + bowl * 3.4) * (1.35 - bat * 0.65) * (phase > 1.2 ? 1.4 : 1);
  const canBeOut = extraKind !== 'noball' && !inn.freeHit;
  const outcome = weighted(rng, [
    ['W', canBeOut ? wicketWeight : 0],
    ['RO', extraKind === 'noball' ? 0 : 0.5],
    [0, 33 / attack], [1, 36], [2, 7], [3, 0.6], [4, 11.5 * attack], [6, 5.6 * attack],
  ]);

  if (outcome === 'W') {
    const kind = weighted(rng, [['caught', 62], ['bowled', 21], ['lbw', 12], ['stumped', 5]]);
    const keeper = fielding.find((p) => p.role === 'keeper').name;
    const fielder = kind === 'caught' ? fielding[Math.floor(rng() * fielding.length)].name : kind === 'stumped' ? keeper : null;
    return { bowler, wicket: { kind, player: inn.striker, fielder } };
  }
  if (outcome === 'RO') {
    return {
      bowler, batRuns: rng() < 0.4 ? 1 : 0,
      wicket: {
        kind: 'run out', player: rng() < 0.5 ? inn.striker : inn.nonStriker,
        fielder: fielding[Math.floor(rng() * fielding.length)].name,
      },
    };
  }
  return { bowler, batRuns: outcome, extra: extraKind === 'noball' ? { type: 'noball', runs: 1 } : null };
}

/** Bowl the next ball of a match that never ends: rolls into innings 2, then into a new game. */
export function simulateBall(match, state, rng) {
  const ready = rollForward(match, state);
  return describeBall(match, ready, nextDelivery(match, ready, rng));
}
