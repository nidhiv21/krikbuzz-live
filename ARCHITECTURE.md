# Architecture

## Diagram

```mermaid
flowchart LR
  fan[React client / PWA] -->|REST, bearer token| api[Express API]
  fan <-->|/ws, since=seq| hub[WebSocket hub]
  sim[Ball simulator] -->|one transaction per ball| db[(Postgres)]
  api --> db
  sim -->|after commit| hub
  api -->|chat| hub
  hub <-->|pub/sub| redis[(Redis)]
  redis <--> hub2[Hub on another instance]
  hub -->|replay and gap filling| db
  sim -.->|queued, never awaited| ai[Commentary and summaries]
  api -->|moderation, question routing| llm[LLM]
  ai --> llm
  ai --> hub
  sim -.-> push[Web push on wickets]
```

API, hub and simulator run in one Node process. With several instances, a database lease picks the one that bowls.

## Life of a ball

1. The simulator locks the match row and reads the score.
2. In that transaction it stores the ball with the next `seq`, updates the score, and scores predictions if the over ended.
3. After the commit, the hub sends the ball to local fans and publishes it to Redis for other instances.
4. Commentary, summaries and push run afterwards. They cannot delay the feed.

## Data model

| Table | Key | Holds |
|---|---|---|
| `users` | `id`, unique `email` | Name, scrypt password hash, role (`fan` or `admin`) |
| `matches` | `id` | Teams, overs, latest `seq`, current score, simulator lease |
| `balls` | `match_id, seq` | Game, innings, over, full ball as JSON, commentary and its source |
| `predictions` | `match_id, game, innings, over_no, user_id` | Bucket, status, actual runs, points |
| `chat_messages` | `id` | Match, user, text. Blocked messages are not stored |
| `summaries` | `match_id, game, innings` | Summary and three highlights |
| `push_subscriptions` | `endpoint` | Match, game, browser subscription |
| `settings` | `key` | Push signing keys |

`game` counts how many times the always-live match has looped. `seq` never resets.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| Score saved on the match row as well as derivable from balls | Fast snapshots and restarts | Stored twice, so both change in one transaction |
| Row lock per match | Gap-free `seq`, no late predictions | Limits writes per match; prediction rushes need a queue at large scale |
| Redis pub/sub, not a durable stream | Simple and fast | Can drop messages, so hubs also fill gaps from Postgres every second |
| LLM picks a function, code writes the answer | Numbers cannot be invented | Questions outside the function list are refused |
| Rejected AI lines become templates | Every ball has a safe line | Some lines are plainer |
| Everything in one service | Easy to run and deploy | Parts cannot scale separately |
| Demo keeps its last 10 games | Bounded storage | Older balls cannot be replayed |

The [README](README.md) covers what would break first at 100,000 fans.
