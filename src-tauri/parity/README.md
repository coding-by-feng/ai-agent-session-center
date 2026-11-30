# Lite Plus parity record (P0)

What the Node server does, recorded so a Rust server can be checked against it. Everything runs on a
scratch server (`server-scratch.mjs`): its own HOME, data folder and hook queue, and stub `ps`,
`pgrep` and `lsof`, so it never sees the real `sessions.db`, settings, hook queue or processes.

| File | What |
|---|---|
| `routes.json`, `ws-types.json` | 339 Express routes and 29 WS types, from `extract-routes.mjs` |
| `inputs.jsonl`, `rust/app-cases/` | 79 GET cases (`probe-routes.mjs` found each route's mounted path) |
| `hooks.jsonl`, `hook-states.jsonl` | 284 scrubbed real hook events (text kept at its length) and `/api/sessions` after each |
| `store-compare.mjs` | offline check of `liteplus-server`'s session store against those states |

```bash
# HTTP: replay against Node (or a Rust build with --build)
SCRATCH_DIR=<scratch> rust-anything app replay src-tauri/parity
# Hooks: start a scratch server (or the front door, BASE=its address), then check
PORT=3999 node --import tsx src-tauri/parity/server-scratch.mjs
node src-tauri/parity/hook-corpus.mjs check src-tauri/parity/hooks.jsonl src-tauri/parity/hook-states.jsonl
# The Rust store alone, no server
cargo build -p liteplus-server --example store_replay   # in src-tauri/
node src-tauri/parity/store-compare.mjs src-tauri/target/debug/examples/store_replay
```

Machine-dependent cases: `/api/claude/models` and `/api/codex/models` depend on the installed CLIs.
The feed posts to `/api/hooks` and must finish in 25 s: the 30 s auto-idle timer would otherwise
make states depend on wall time. Not covered: the heavy-work boundary (no turn with exactly 11
tool calls). Not recorded yet: mutating routes (POST/PUT/DELETE), WS message flows, terminals.

## Rust-answered routes and their checks

With `LITEPLUS_DB=<file>` (and `LITEPLUS_QUEUE_DIR=<dir>`) the front door answers from Rust state:
hooks and the queue (`hook-corpus.mjs`, `queue-stress.mjs`), the hook tables (`db-compare.mjs`),
`/api/sessions/history` and `/api/db/{sessions,projects}` (`route-compare.mjs`) `/api/agenda` (`agenda-compare.mjs`) and session notes (`notes-compare.mjs`, after the hook corpus). Each compares with Node directly (its port is in the front door's log,
`[parity] server on <port>`).

Routes Node gates for remote clients (history, notes) are answered by Rust only for a plainly
local request (`local.rs`: no forwarding headers or credentials, loopback Host and Origin);
the rest go to Node. Known difference: a database error (a note for an unknown session) is a bare
500 in Rust, Express's error page with a stack trace in Node.

Synthetic corpus: the scrubbed real queue holds only Bash calls, so `hooks-synth.mjs` writes
`hooks-synth.jsonl` (permission requests, questions, plans, parallel and subagent dialogs,
compaction, the Notification guess, Codex, oversized inputs); its states are recorded from Node
(`hook-states-synth.jsonl`). Check each corpus on a fresh front door: states assume no earlier
sessions. `state-diff.mjs` counts differing session fields between two state files.

WebSocket: the front door relays every upgrade to Node (`ws.rs`) with the headers Node's gate
reads; `ws-relay-check.mjs` compares a relayed and a direct socket (both directions) and the
gate's close codes. Rust sends no messages of its own yet, so routes whose writes broadcast (the
shared queue) stay in Node until the WS manager is ported.

Known gap until P5: axum matches paths exactly, Express case-insensitively and with a trailing
slash, so `/api/Agenda/` still reaches Node, which has its own copy of the data.
