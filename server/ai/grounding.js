// Checks applied to every sentence an LLM writes before a fan sees it. If a check fails, the text is
// thrown away and a template filled from the ball data is used instead.

const WORDS = { two: 2, three: 3, five: 5, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 };

/** Things ball data never contains: shots, field positions, delivery types, crowd, weather. */
const NOT_IN_DATA = /\b(cover|covers|point|mid-?wicket|mid-?on|mid-?off|long-?on|long-?off|third man|fine leg|square leg|slips?|gully|yorker|bouncer|full toss|googly|doosra|leg-?spin|off-?spin|spinner|seamer|swing(s|ing)?|pulls?|pulled|hooks?|hooked|sweeps?|swept|cuts?|drives?|driven|drove|flick(s|ed)?|glance[sd]?|lofted|crowd|stadium|weather|rain|dew|pitch|umpire|review|km\/?h|kph|mph|met(er|re)s?)\b/i;

export const numbersIn = (text) => {
  const digits = [...text.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  const words = [...text.toLowerCase().matchAll(/[a-z]+/g)].map((m) => WORDS[m[0]]).filter(Boolean);
  return [...digits, ...words];
};

const mentions = (text, name) => name.split(' ').some((part) => new RegExp(`\\b${part}\\b`, 'i').test(text));
const allPlayers = (match) => match.teams.flatMap((t) => t.players.map((p) => p.name));

export function commentaryIsGrounded(line, ball, match) {
  if (typeof line !== 'string' || line.length < 8 || line.length > 180 || /[\n<>{}]/.test(line)) return false;
  if (NOT_IN_DATA.test(line)) return false;

  const involved = [ball.batter, ball.nonStriker, ball.bowler, ball.wicket?.player, ball.wicket?.fielder].filter(Boolean);
  if (allPlayers(match).some((name) => !involved.includes(name) && mentions(line, name))) return false;

  const { score } = ball;
  const allowed = new Set([
    ball.runs, ball.batRuns, ball.extra?.runs, ball.over, ball.over - 1, ball.ball, Number(ball.label),
    score.runs, score.wickets, score.legalBalls, Number(score.overs), score.runRate, score.target, score.need, score.ballsLeft, score.requiredRate,
  ]);
  if (numbersIn(line).some((n) => !allowed.has(n))) return false;

  // Event words must match the event.
  if (/\b(fours?|boundary)\b/i.test(line) && ball.runs !== 4 && ball.boundary !== 4) return false;
  if (/\b(six|sixer|maximum)\b/i.test(line) && ball.boundary !== 6) return false;
  if (/\b(wicket|out|gone|departs|dismissed|bowled|caught|lbw|stumped)\b/i.test(line) && !ball.wicket) return false;
  if (/\bwide\b/i.test(line) && ball.extra?.type !== 'wide') return false;
  if (/\bno[- ]ball\b/i.test(line) && ball.extra?.type !== 'noball') return false;
  return true;
}

/**
 * For longer text. `facts` is { general: number[], players: { name: number[] } }. A number passes only if
 * it is a match total or belongs to a player named in the same sentence, so figures cannot be swapped around.
 */
export function sentenceIsGrounded(sentence, facts, match) {
  if (typeof sentence !== 'string' || sentence.length < 8 || sentence.length > 320 || NOT_IN_DATA.test(sentence)) return false;
  const allowed = new Set(facts.general);
  for (const name of allPlayers(match)) {
    if (!mentions(sentence, name)) continue;
    if (!facts.players[name]) return false;
    facts.players[name].forEach((n) => allowed.add(n));
  }
  return numbersIn(sentence).every((n) => allowed.has(n));
}
