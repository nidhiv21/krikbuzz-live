import { commentaryIsGrounded } from './grounding.js';

const last = (name) => name.split(' ').pop();
const pick = (list, seed) => list[seed % list.length];

/** Commentary built only from the ball. Used without an LLM, and whenever the LLM's line is rejected. */
export function templateLine(ball) {
  const [bat, bowl, s] = [last(ball.batter), last(ball.bowler), ball.score];
  const at = `${s.battingTeam} ${s.runs}/${s.wickets}`;
  if (ball.wicket) {
    const { kind, fielder, player } = ball.wicket;
    const who = last(player);
    const how = {
      caught: fielder === ball.bowler ? `caught and bowled by ${bowl}` : `caught by ${last(fielder ?? '')} off ${bowl}`,
      bowled: `bowled by ${bowl}`, lbw: `lbw to ${bowl}`,
      stumped: `stumped by ${last(fielder ?? '')} off ${bowl}`, 'run out': `run out, ${last(fielder ?? '')} with the throw`,
    }[kind];
    return pick([`OUT! ${who} is ${how}. ${at}.`, `Big moment: ${who} ${how}. ${at}.`, `${who} has to go, ${how}. ${at}.`], ball.seq);
  }
  if (ball.boundary === 6) return pick([`SIX! ${bat} launches ${bowl} over the rope. ${at}.`, `Maximum! ${bat} takes on ${bowl} and clears the rope.`, `That is huge from ${bat}, six more off ${bowl}. ${at}.`], ball.seq);
  if (ball.boundary === 4) return pick([`FOUR! ${bat} finds the rope off ${bowl}. ${at}.`, `${bat} beats the field for four. ${at}.`, `Four more to ${bat}, and ${bowl} won't enjoy that one.`], ball.seq);
  const n = ball.runs;
  const runs = `${n} run${n === 1 ? '' : 's'}`;
  switch (ball.extra?.type) {
    case 'wide': return n > 1 ? `Wayward from ${bowl}: wide, and ${runs} in total. ${at}.` : pick([`Wide from ${bowl}, a free run to ${s.battingTeam}.`, `${bowl} strays, wide called. ${at}.`], ball.seq);
    case 'noball': return `No-ball from ${bowl}, ${runs} off it, and a free hit to come.`;
    case 'bye': return `Byes: ${runs}, past everyone. ${at}.`;
    case 'legbye': return `Off the pads of ${bat}, leg byes: ${runs}. ${at}.`;
  }
  if (n === 0) return pick([`Dot ball. ${bowl} keeps ${bat} quiet.`, `No run, ${bowl} wins that one against ${bat}.`, `${bat} can't get ${bowl} away. ${at}.`, `Tight from ${bowl}, nothing for ${bat}.`], ball.seq);
  if (n === 1) return pick([`${bat} takes a single off ${bowl}.`, `Just the one for ${bat}. ${at}.`, `${bat} works ${bowl} for a single and changes ends.`], ball.seq);
  return pick([`${bat} runs hard and collects ${n} off ${bowl}.`, `Good running, ${n} more for ${bat}. ${at}.`], ball.seq);
}

const SYSTEM = `You write live cricket commentary. The user message is JSON: a list of balls.
Reply with JSON: {"lines":[{"seq":<seq>,"text":"<one line>"}]}, one entry per ball.
Rules for each line:
- One lively sentence, at most 20 words, plain text, no emoji.
- Use only facts in that ball's JSON. Never state a number that is not there.
- Never describe the shot, where the ball went, the type of delivery, the crowd or the weather: that is not in the data.
- Name only players in that ball.`;

const forPrompt = (b) => ({
  seq: b.seq, over: b.label, batter: b.batter, bowler: b.bowler, runs: b.runs, boundary: b.boundary,
  extra: b.extra?.type ?? null, wicket: b.wicket,
  score: `${b.score.battingTeam} ${b.score.runs}/${b.score.wickets}`, need: b.score.need, ballsLeft: b.score.need ? b.score.ballsLeft : undefined,
});

/**
 * Runs behind the live feed: balls are already with fans when they are queued here. Balls that arrive
 * while a call is running or the pacing gap is open are sent together, so one call covers several balls.
 */
export function createCommentary({ llm, config, hasViewers, save }) {
  const queue = [];
  let running = false, day = '', used = 0, nextCall = 0;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const store = (ball, text, source) =>
    save(ball, text, source).catch((err) => console.error('[commentary]', err.message));

  async function mayCallLlm(matchId) {
    if (!llm.enabled || !llm.available()) return false;
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; used = 0; }
    return used < config.commentaryPerDay && (await hasViewers(matchId));
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        const { match } = queue[0];
        if (!(await mayCallLlm(match.id))) {
          for (const { ball } of queue.splice(0)) await store(ball, templateLine(ball), 'template');
          continue;
        }
        await wait(Math.max(0, nextCall - Date.now()));
        nextCall = Date.now() + config.commentaryGapMs;
        used++;
        const batch = queue.filter((e) => e.match === match).slice(0, 8);
        batch.forEach((e) => queue.splice(queue.indexOf(e), 1));
        const reply = await llm.json({ system: SYSTEM, input: batch.map((e) => forPrompt(e.ball)), timeoutMs: 8000, maxTokens: 1500 });
        const lines = new Map((Array.isArray(reply?.lines) ? reply.lines : []).map((l) => [l?.seq, l?.text]));
        for (const { ball } of batch) {
          const line = typeof lines.get(ball.seq) === 'string' ? lines.get(ball.seq).trim() : null;
          const ok = commentaryIsGrounded(line, ball, match);
          await store(ball, ok ? line : templateLine(ball), ok ? 'ai' : 'template');
        }
      }
    } finally {
      running = false;
    }
  }
  return { add(match, ball) { queue.push({ match, ball }); drain(); } };
}
