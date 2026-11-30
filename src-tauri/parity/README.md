# Lite Plus parity record (P0)

What the Node server does, recorded so a Rust server can be checked against it. Everything runs on a
scratch server (`server-scratch.mjs`): its own HOME, data folder and hook queue, and stub `ps`,
`pgrep` and `lsof`, so it never sees the real `sessions.db`, settings, hook queue or processes.

| File | What |
|---|---|
| `routes.json`, `ws-types.json` | 339 Express routes and 29 WS types, from `extract-routes.mjs` |
| `inputs.jsonl`, `rust/app-cases/` | 79 GET cases (`probe-routes.mjs` found each route's mounted path) |
| `hooks.jsonl`, `hook-states.jsonl` | 170 scrubbed real hook events and `/api/sessions` after each |

```bash
# HTTP: replay against Node (or a Rust build with --build)
SCRATCH_DIR=<scratch> rust-anything app replay src-tauri/parity
# Hooks: start a scratch server, then check (record rewrites the states)
PORT=3999 node --import tsx src-tauri/parity/server-scratch.mjs   # prints its scratch folder
QUEUE_FILE=<scratch>/queue/queue.jsonl node src-tauri/parity/hook-corpus.mjs check src-tauri/parity/hooks.jsonl src-tauri/parity/hook-states.jsonl
```

Machine-dependent cases: `/api/claude/models` and `/api/codex/models` depend on the installed CLIs.
Not recorded yet: mutating routes (POST/PUT/DELETE), WS message flows, terminals.
