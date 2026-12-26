import { oversText, runRate } from '../../shared/cricket.js';
import { sentenceIsGrounded } from './grounding.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function inningsFacts(match, state, number) {
  const inn = state.innings[number - 1];
  const bat = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls).slice(0, 3);
  const bowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 3);
  const bigOver = inn.overs.reduce((a, b) => (b.runs > a.runs ? b : a));
  return {
    innings: number, battingTeam: match.teams[inn.battingTeam].name, bowlingTeam: match.teams[inn.bowlingTeam].name,
    runs: inn.runs, wickets: inn.wickets, overs: oversText(inn.legalBalls), runRate: runRate(inn.runs, inn.legalBalls), extras: inn.extras.total,
    fours: inn.batters.reduce((s, b) => s + b.fours, 0), sixes: inn.batters.reduce((s, b) => s + b.sixes, 0),
    target: inn.target, result: state.result,
    topBatters: bat.map((b) => ({ name: b.name, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes })),
    topBowlers: bowl.map((b) => ({ name: b.name, wickets: b.wickets, runs: b.runs, overs: oversText(b.legalBalls) })),
    biggestOver: { over: bigOver.over, runs: bigOver.runs, bowler: bigOver.bowler },
  };
}

export function templateSummary(f) {
  const [bat, bowl] = [f.topBatters[0], f.topBowlers[0]];
  return {
    summary: `${f.battingTeam} made ${f.runs}/${f.wickets} in ${f.overs} overs at ${f.runRate} an over. ${f.result ? `${f.result}.` : `${f.bowlingTeam} need ${f.runs + 1} to win.`}`,
    highlights: [
      `${bat.name} led the batting with ${plural(bat.runs, 'run')} off ${plural(bat.balls, 'ball')}.`,
      `${bowl.name} was the pick of the bowlers with ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs.`,
      `Over ${f.biggestOver.over} was the biggest, with ${plural(f.biggestOver.runs, 'run')} off ${f.biggestOver.bowler}.`,
    ],
  };
}

function groundingFacts(f) {
  const players = {};
  const add = (name, ...numbers) => (players[name] ??= []).push(...numbers.map(Number));
  for (const b of f.topBatters) add(b.name, b.runs, b.balls, b.fours, b.sixes);
  for (const b of f.topBowlers) add(b.name, b.wickets, b.runs, b.overs);
  add(f.biggestOver.bowler, f.biggestOver.over, f.biggestOver.runs);
  const margin = (f.result?.match(/\d+/g) ?? []).map(Number);
  return { players, general: [f.runs, f.wickets, Number(f.overs), f.runRate, f.extras, f.fours, f.sixes, f.target, f.innings, f.target ? null : f.runs + 1, ...margin] };
}

const SYSTEM = `You summarise one innings of a cricket match. The user message is JSON with every fact you may use.
Reply with JSON: {"summary": "<two sentences>", "highlights": ["<one sentence>", "<one sentence>", "<one sentence>"]}
Use only numbers and names from the JSON, written as digits. When you give a player's figure, name that player in the same sentence.
Do not calculate new numbers. Do not describe shots, field positions, crowd or weather. Exactly 3 highlights, each about something different.`;

export function createSummariser({ llm }) {
  return async function summarise(match, state, number) {
    const facts = inningsFacts(match, state, number);
    const reply = await llm.json({ system: SYSTEM, input: facts, timeoutMs: 12_000, maxTokens: 1200 });
    const grounding = groundingFacts(facts);
    const sentences = (text) => (typeof text === 'string' ? text.split(/(?<=[.!?])\s+(?=[A-Z])/) : [null]);
    const ok = reply && Array.isArray(reply.highlights) && reply.highlights.length === 3
      && [...sentences(reply.summary), ...reply.highlights].every((s) => sentenceIsGrounded(s, grounding, match));
    const text = ok ? { summary: reply.summary, highlights: reply.highlights } : templateSummary(facts);
    return { innings: number, team: facts.battingTeam, score: `${facts.runs}/${facts.wickets}`, overs: facts.overs, ...text, source: ok ? 'ai' : 'template' };
  };
}
