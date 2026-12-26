# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions with a leaderboard, moderated fan chat, and "Ask the match". One Node service serves the API, the WebSocket hub, the ball simulator and the React client.

## Run it

Needs Node 22 or newer. No database, Redis or API key is needed locally.

```
npm install
npm run build
npm start          # http://localhost:3000
```

Copy `.env.example` to `.env` to set an admin account, an LLM key, Postgres or Redis. For client work, run `npm run dev` and `npm run dev:web` together.

| Command | What it does |
|---|---|
| `npm test` | Unit, contract, realtime, replay and two-instance tests |
| `npm run test:live -- https://your-link` | Checks a deployed link: 50 clients, order, latency, reconnect, contract |
| `docker compose up --build` | Two instances behind nginx with Postgres and Redis, on port 8080 |

## Test logins

Created when `SEED_TEST_LOGINS=true`, as in `render.yaml`. They are public on purpose. The only extra power an admin has is bowling balls.

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.test` | `krikbuzz-fan` |
| Admin | `reviewer@krikbuzz.test` | `krikbuzz-reviewer` |

## Feature status

| Item | Status |
|---|---|
| M1 Auth and roles | Done, tested |
| M2 Live feed and scorecard | Done, tested |
| M3 Realtime and replay | Done, tested locally with 50 clients |
| M4 Predictions and leaderboard | Done, tested |
| M5 Chat, rate limit, moderation | Done. Word filter tested; LLM layer tested with fake replies only |
| M6 Commentary and Ask the match | Done. Tested with fake LLM replies and with no LLM; not yet with a real key |
| M7 Mobile UI, states, accessibility basics | Done, checked in a browser |
| G1 Two instances with Redis | Done, tested in CI on real Postgres and Redis |
| G2 Innings summary | Done. Same LLM caveat as M6 |
| Bonus: offline scorecard (PWA) | Done, checked in a browser |
| Bonus: wicket push, voice questions | Built, not yet tried on a real device |

## AI usage log

- **Claude Code (Claude Opus 5.6)** wrote the code, tests, configuration and documentation in this repository, working from the project brief and the author's prompts.
- It also ran the automated tests, the 50-client check and the browser checks reported above.
- **In the app itself**, an LLM is used at runtime for commentary, question routing, moderation and innings summaries, as described below.

## How it fits together

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, data model and trade-offs.

```
simulator ──> one transaction: lock match row, store ball with next seq, update score, score predictions
                   │ commit
                   ├──> hub (this instance) ──> every connected fan
                   ├──> Redis pub/sub ──> hubs on other instances ──> their fans
                   └──> queue: AI commentary, wicket push, innings summary   (the feed never waits for these)
```

| Path | Role |
|---|---|
| `shared/cricket.js` | The rules of cricket as a pure function, `state + ball -> state`. The server, browser and tests share it |
| `server/matches.js` | Bowling a ball, predictions, leaderboard, simulator loop |
| `server/hub.js` | WebSocket rooms, replay, fan-out |
| `server/ai/` | Commentary, question routing, moderation, summaries, grounding checks |
| `web/src/liveMatch.js` | Client feed: applies balls in order, reconnects, saves for offline |

## Design decisions

**Sequence numbers.** `seq` is taken inside the transaction that stores the ball, under a lock on the match row. It has no gaps or duplicates, even when an admin and the simulator bowl at once.

**Reconnect.** The client sends the last `seq` it applied. The hub sends missed balls from memory (the last 3,000), or from the database if the fan is further behind. The last step, "send what is left and join the live list", is one synchronous block, so no live ball can slip in before a missed one. The client also refuses to apply a ball that is not exactly `seq + 1`, and reconnects instead.

**Predictions.** The insert takes a shared lock on the match row, and bowling takes an exclusive one. A prediction therefore commits before the over's first ball or sees that the over has begun and gets a 409. The primary key (match, game, innings, over, fan) makes a second prediction impossible. The leaderboard is a sum over scored rows. "3 for the next one" is read as one bucket away in either direction.

**No invented statistics.**
- *Ask the match:* the LLM never writes an answer. It can only map a question to one of a fixed list of functions, and its choice is validated. Code then computes the answer from stored balls. Anything else is refused.
- *Commentary and summaries:* the LLM writes the sentence, and code checks it before anyone sees it. Every number must be in the data, every player must be in that ball, and words such as "four" or "wicket" must match the event. Shots and field positions are rejected because the data does not have them. A failed line is replaced by a template filled from the ball.
- These checks cover numbers, names and events. They cannot judge tone or every possible claim.

**Moderation.** A word filter (English, Hindi, Hinglish, with spacing and character tricks) blocks at once, then the LLM judges what is left. If the LLM is slow or down, the filter's decision stands.

**LLM budget.** Free tiers can be as low as 100 requests a day, and a ball every 2.5 seconds is about 34,000 balls a day. Commentary is therefore batched, paced, capped per day, and only uses the LLM while someone is watching. Otherwise the template line is used. The feed marks AI lines with "AI".

**Several instances.** Every instance runs the simulator loop, and a 6-second lease in the database lets one of them bowl. If it dies, another takes over within about 9 seconds. Redis pub/sub can lose messages, so each hub also fills gaps from the database once a second.

**Security.** scrypt password hashes, signed tokens with a fixed algorithm, roles read from the database on every request, log-in limits, request validation, a content security policy, and push endpoints limited to real browser push services.

## API notes

Beyond the required contract:

- `GET /api/matches/:id` returns the full snapshot: score state, `seq` and recent balls.
- `GET /api/matches/:id/predictions/me`, `/chat` and `/summaries`.
- `over` is 1-based and matches `over` on each ball. `nextOver` on the match says what to predict next.
- `POST /simulate` takes `{ "balls": 1..60 }`. The `exhibition` match only moves when an admin bowls.
- Errors look like `{ "error": "message", "code": "over_locked" }`: 400 invalid, 401 not logged in, 403 not an admin, 409 locked or already predicted, 422 abusive, 429 too fast.
- WebSocket messages have a `type`: `hello`, `ball`, `commentary`, `chat`, `leaderboard`, `presence`, `summary`.
- The demo loops forever, so games older than the last 10 are pruned (`DEMO_KEEP_GAMES`). `since=0` returns everything still stored.

## What breaks first at 100,000 fans

These are estimates from the design, not load-test results.

1. **Chat fan-out.** Cost is messages times fans. If 1% of fans send one message every 10 seconds, that is 100 messages a second and 10 million sends a second. Fix: split chat into rooms of a few thousand, or sample and batch it.
2. **One Node process.** A ball is about 0.6 KB, so 100,000 fans need about 60 MB per ball from a single-threaded send loop. Fix: around 10 to 20 instances behind a load balancer. Redis pub/sub already supports this.
3. **Everyone reconnecting together** after a restart. Clients already spread their retries at random and replay comes from memory. The snapshot request should then move behind a CDN with a 1-second cache.
4. **The prediction rush.** Up to 100,000 inserts arrive in the 15 seconds before an over locks, all touching one row lock. Fix: queue them in Redis with a cut-off `seq` and write in batches. The leaderboard sum should become a running total per fan.

## Deploy

`render.yaml` creates the web service and Postgres on Render. Any host that runs a Dockerfile and allows WebSockets works. Set `JWT_SECRET`, `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and one LLM key. Push, voice and offline mode need HTTPS. Avoid plans that sleep when idle, because the match stops while the service sleeps.
