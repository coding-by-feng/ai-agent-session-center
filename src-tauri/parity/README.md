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

Session setters (`edits.rs`, `session_edits.rs`): title, remark, AI popups, Automation level,
sharing (one session or all), pins and their order, alert level, Mute and Alert, accent colour and
robot model, plus deleting a card and clear-all. Node still validates, answers and broadcasts; a change it accepted is applied to the
Rust store (title and remark to SQLite too), so Rust's `/api/sessions` stays the same.
`edits-compare.mjs` makes sessions with hooks, sends a seeded run of valid, invalid and
unknown-id setter requests through the front door and compares both servers' `/api/sessions`
every 10 requests; it prints which action and status pairs it reached. Run `db-compare.mjs` after
it for the title and remark columns. Mute and Alert pick a level from the session's room and the
alert-level table, both still Node's, so Rust reads the chosen level back from Node until rooms
move. A deleted card that comes back gets its prompts from SQLite on `SessionStart`, as in Node. Clear-all
is accepted only on an empty store or from the restore-claim holder, so the run takes the claim
and clears once mid-run. A remote device's pin order is applied with the shared-pins rule, but the run sends only
local requests (a remote one needs a password set).

Rooms (`rooms.rs` in both crates): the mirror lives in Rust. `GET /api/rooms` is answered by Rust
for a plainly local request; an accepted `PUT /api/rooms` is read the way zod reads it (schema key
order, defaults, unknown fields and junk alert levels dropped) into the Rust mirror; sharing a
session and share-all bump its revision as `republish()` does. `rooms-compare.mjs` compares both
servers' `GET /api/rooms` after every push (accepted, refused, repeated), share and delete. The
seed (`$LITEPLUS_DATA_DIR/workspace-snapshot.json`, read on first use) is checked by a unit test:
the live run can't reach the Node child's scratch file. Room changes from other devices
(`/api/rooms/ops`) and the remote cut stay in Node.

Daily review (`daily.rs`): `GET /api/daily-review?day=` is answered by Rust for a plainly local
request, from its history and room mirror. The summary is still written by Node (`claude -p`);
the front door marks the day as being summarized while Node writes it and saves an accepted
summary to its own `daily_reviews`. `daily-route-compare.mjs` compares the answers for several
days and bad ones (a repeated `day` too) before, during and after a summary and once it is stale,
with times labelled by first appearance (each server stamps prompts with its own clock); run
`db-compare.mjs` after it for `daily_reviews` (created at startup by both, as Node does). Start the front door with `TZ=UTC`, as the scratch
Node runs. The scratch server stubs `claude` (a canned answer after `PARITY_CLAUDE_DELAY` s) and
the login-shell lookup `resolveCli` makes, so no check ever runs the real CLI. Not reached: a
re-keyed session (its room found by its old id), since re-keys are not ported.

Shared prompt queue (`queues.rs`, `server/src/queue_mirror.rs`): `GET /api/sessions/:id/queue`
and `GET /api/queues` are answered by Rust for a plainly local request, from a copy of Node's
`session_queues`. Node still writes every queue (saves, appends, MCP centrals); one internal,
anonymous socket to Node (no client id, so presence never counts it) seeds the copy from
`GET /api/queues` and applies each `queue_update`, newer versions only, keeping Node's `updatedAt`
exactly (windows send it back as `baseUpdatedAt`). Until that socket is connected and seeded, or
after it drops, the reads go to Node. With a dashboard password the socket gets 4001 (no owner
token outside headless), so the reads stay Node's. `queue-compare.mjs`: saves (current and stale
base, refused bodies), appends, resumes, and writes straight to Node standing in for centrals.
An accepted save's answer is held until the copy has it (read-your-writes); not reached on
loopback, where Node's broadcast lands before its answer.

Saved prompts (`snippets.rs`): `GET /api/snippets` is answered by Rust for a plainly local
request from a copy of Node's list, seeded from `GET /api/snippets` on the queue mirror's socket
and replaced by each newer `snippets_update`. Every change is still Node's; its answer is held
until the copy has the revision it names. `snippet-compare.mjs` runs saves, renames, uses,
deletes and imports (through the front door and straight to Node) up to the 500 cap.

Terminal-launched sessions (start of the switch): the scratch server's `claude` is also a fake
interactive CLI. Inside a dashboard terminal it prints `PARITY-STUB-CLAUDE <id>` and sends the
hooks a real session would to `$PARITY_HOOK_URL` (SessionStart, then UserPromptSubmit + Stop per
typed line, SessionEnd on `/exit`); the scratch login shell is `zsh -f`, so no profile can put a
real CLI ahead of it. `terminal-scenario.mjs` (`BASE`, `WORK_DIR`) starts terminals, types over
the WebSocket (output is base64) and prints the settled session list, ids and times labelled;
it stops when the marker never shows. On plain Node: Priority 1 re-keys each card to the agent's
id, titles come from the launch or the folder, a second launch in the same folder is
de-duplicated, `/exit` ends the card.

Switched mode (`LITEPLUS_SWITCHED=1`, tests only): the front door owns plain local `claude`
terminals. `POST /api/terminals` (fields workingDir, command `claude`, sessionTitle, forceNew,
requireExistingDir, resumeSessionId, originalSessionId, permissionMode, model, effortLevel, remoteControlName,
and a workspace restore's `command: ''` + `startupCommand`: its line is typed model-scrubbed, named only by a
given title, tapped, with no flags or after-start typing, and the card's `sshCommand`/`cliSource` come from it;
a startup line naming codex, opencode or a central's MCP keys, one over 1024, or one beside a resume goes to Node;
`restoreBatch: true` paces those typed lines as `launchQueue.ts` does (`server/src/launch_queue.rs`: four at once,
in order; a slot frees on the terminal's first hook, its exit or after 20 s; a subscribe starts a waiting card at once);
the connecting timeout (30 s for claude/codex, 3 s otherwise) turns a still-connecting card idle, `startHeard: false`
when its terminal was never heard, and a hook from the card's terminal clears that mark (`hearTerminal`);
Claude Code's folder-trust question is answered with Enter once, as createTerminal does for every launch (the last
8192 characters of output, escapes, spaces and commas removed, lower-cased, watched for 60 s; the fake asks it
with `--parity-trust`, and without the Enter the card never links);
a fresh launch runs in tmux when asked (`useTmux`, `tmuxSession`; a restore's typed line never does). The parity `tmux` is a
fake and stays one: a real tmux server's panes carry this Mac's environment and could start the real `claude`;

Session matching (`server/src/session_matcher.rs`, Priorities 0 to 5): `match-compare.sh [cases] [seed]` drives Node's own
`matchSession` (real pending links) and the Rust one with the same random states and hooks, and prints how often each way of
matching was reached: a way at 0 fails the run. Live, the scenario's m1–m5 folders cover 1b, 4.5, 2 before 3, and a closed
terminal's link. Not checked live: Priority 4 (`ps` is a stub).

The whole of `handleEvent`: `event-compare.sh [cases] [seed]` drives Node's own function and the Rust store with random
cards and hook sequences and compares every card, the re-key, the removal and the team after each hook (`SHARE=1`: with the
share default on). Node's private maps are exposed by a line appended as `sessionStore.ts` and `teamManager.ts` load; its
timers never run, and `cliSource` and `central` are compared by value only, not by place among the keys. Live, the scenario's
m6 and m7 cover the share default, an absorbed connecting card (`session_removed`) and a team (`team_update`). It also carries out the
transcript reads a hook asked for, the file's growth, `queue/resume` and the status line's readings. Not ported:
`isRestartedAwayEvent` (with the restart route) and a start-up command that names a central's flags (not kept). Not checked live: the absorb refused because the card's own terminal runs.

Closing (`closing.rs`, switched mode, plainly local requests): kill, delete, close terminal, write, output and prefill for
Rust-owned cards, checked live after the restore batch. On purpose a Rust kill signals only processes in the card's own PTY
session; Node's folder scan and its kill of a bare hook-reported pid are not ported, so an external card's kill, like a
central's, goes to Node (404 there). Still Node's: take-input, reconnect, restart, resume, fork, clone, spawn-floating.

Setters (`setters.rs`, switched mode, plainly local): title, remark, pin, pinned order, AI popups, Automation, sharing,
share-all, alert level, Mute, Alert, accent and model on Rust-owned cards, checked live by id and by old terminal id.
Mute and Alert read the rooms in Rust and the level table from Node. Sharing does not raise the rooms' revision here
(Node numbers it), and `GET /api/rooms` maps only ids the store holds. A refused body still goes to Node, except `hook-level`.

Relaunch lines (`server/src/relaunch.rs`, `relaunch-compare.sh [cases] [seed]`): resume, reconnect and the restore's
renamed line against Node's own functions on random cards, with conversations on and off disk.

Restart, resume and reconnect (`session_restart.rs` in the server crate, `restart.rs` in the app) of a local `claude` card
are Rust's. Another CLI, a central's card, a fork, a split pair and a HISTORY row stay Node's, which has no such card and
refuses. Known differences: Node's kill of a relaunched card starts the `|| claude` fallback and re-keys the killed card
(seen live), Rust's does not; a resume asked for by an old id opens a terminal in Node before it answers 500, Rust only
answers; the terminal limit is not checked; reconnects that overlap wait for each other instead of sharing one promise.
The stub `pgrep -P` lists only fake agents, so a close finds the agent in its terminal.

Fork and clone (`copies.rs`, lines in `relaunch.rs`, compared by `relaunch-compare.sh`) of a local `claude` card are Rust's.
Kept from Node: a copy's first prompt renames it (its title counts as automatic), a copy never takes the Automation mark,
and a fork of a fork is typed `claude --continue --fork-session`, because a fork's card keeps its terminal id: it continues
the folder's newest conversation, which need not be that fork's. To compare the lines, `apiRouter.ts` exports
`buildForkCommand` and `stripClaudeSessionFlags` on this branch.

AI popups (`floating.rs` in the server crate, compared by `floating-compare.sh`; `popups.rs` in the app) on a local `claude`
card and a local card's ops shell are Rust's. Popups and ops shells check the terminal limit. For the comparison
`floatingSessionSpawner.ts` exports its two line builders on this branch. An ops shell asked for by an old id is refused by
both; Node leaves that shell running. A closed ops shell stays on its card as `opsTerminalId` in both.

Recap and summarize (`recaps.rs` in the app; `recap.rs` and `claude_print.rs` in the server crate, the text compared by
`recap-compare.sh`) on a Rust-owned card and a plainly local request. The daily summary is still written by Node. One
difference on purpose: a summarizer that ignores SIGTERM is killed after 5 s (Node only sends SIGTERM). A body not sent
as JSON starts, types and ends nothing (`closing::json_text`), as with Node.

The server's own timers (`Store::tick`, `fire_approval_timers`, `screen.rs`, `process_monitor.rs`, compared by
`timers-compare.sh`) are announced in switched mode. The `hasChildProcesses` check is copied with its effect: Node's answers
true with and without children, so a Bash or Task call with a known pid is never guessed as an approval. A
`claude` started outside AASC becomes a card every 20 s (`discovery.rs` here and in the crate, compared offline by the
`args` and `found` cases and live by a process list the stubs serve from `$PARITY_PROCS`). Node's own scan takes the agents
in Rust's terminals for external ones: its `external-` frames are dropped on plainly local sockets, but a new socket's first
snapshot is still Node's, so they can show there until the switch-over. An external card's kill is
still Node's (the Rust card follows it), and a process under Node itself is never taken for an external one. A dialog answered in its terminal ends the wait at 400, 1200 or 2500 ms after the last key, once the
spinner is back (`dialog_close.rs`, `dialogs.rs`; compared offline by `timers-compare.sh` and live by the scenario's D* cards).
When the 15 s dead-process check lands inside a kill's wait, the killed card gains a `SessionEnd`, in Node as here: the final
dump then differs in that one card, so rerun. In the live scenario
the cards older than the recap block may end waiting or idle: they cross the 5 min limit around the final dump. Run
`recap-compare.sh` with at most 20,000 cases per seed (more overflows a Node string).

A `claude` session on another computer (`ssh.rs` in the server crate; `terminals.rs`, `restart.rs`, `copies.rs` and
`popups.rs` in the app) is Rust's too: launch, restore, resume, reconnect, restart, fork, clone, popups, ops shell and kill.
`ssh-compare.sh` runs the real `createTerminal` on a fake PTY and a fake clock (what it spawns and every line it types, to
the millisecond); `relaunch-compare.sh` and `floating-compare.sh` have cards on other computers; the live scenario uses a
fake `ssh` that asks one user for a password, so no check ever connects. Copied with its effects: a shell that shows no
prompt for 10 s is typed into anyway, even at a password question. A terminal's input is written by its own thread (`pty.rs`): an `ssh` that reads
nothing, as while it connects to a host that never answers, would otherwise hold up the socket that typed into it. Until
the switch-over the two servers each remember their own last username, for a launch that names none.
`GET /api/ssh-keys` and `POST /api/tmux-sessions` are Node's.

Reading what an agent wrote (`turns.rs`, `session_runtime.rs`, `stop_hooks.rs`; `runtime_watch.rs` in the app): a Claude
transcript or Codex rollout says that the user stopped a turn, that Stop hooks still hold a prompt, that the answer asks
for "proceed", and the model, effort and context. `runtime-compare.sh` runs the pure readers; `turns.rs` is compared by
`event-compare.sh`. Plan limits (`plan_usage.rs`, `plan_files.rs`) come from the gated `planUsageCodec` port through the
`plan-codec` crate (it includes that crate's sources, so the port stays the gated one); `plan-compare.sh` runs Node's
whole service against the Rust one. Differences kept on purpose: the front door looks at each file every 50 ms
(plan snapshots 100 ms) where Node has `fs.watch`, so a reading comes up to that much later; a folder is read only when its
parent too is this user's and closed to others, so nobody can swap it between the check and the read; files are opened
without blocking and checked once open; a path the front door was never
given (`AASC_RUNTIME_DIR`, `AASC_USAGE_DIR` or `LITEPLUS_QUEUE_DIR`) is not read, so a check never reads this machine's
real folders. The live block is `RUNTIME_CASES` in the scenario, over folders `switched-compare.sh` makes; it waits about
2 s per step, because Node looks for a new folder every 10 s and for a missing transcript at the next hook.

In switched mode `POST /api/hooks` reaches the Rust store only from a plainly local JSON request that passes Node's own
validation (the scenario posts as a page would, and with bad hooks); anything else goes to Node, whose gate answers.

A Rust terminal answers only a plainly local socket, and takes typing and resizes only from one that subscribed
(`ws-terminal-check.mjs`, on a switched front door). The phone's foreground rule is not ported.

Closing a terminal signals its children and hangs its shell up together; waiting for the children first let the shell of
`claude --resume x || claude` start the fallback (tested with job control). The SIGSTOP held meanwhile closes what is left
of that gap; no test shows it (removing it alone still passes). The kill route closes the terminal first for the same reason. Node's close relies on signalling both in one tick, and Node's kill
route ends the agent before it closes the terminal.


`/effort ultracode` and `/remote-control <name>` are typed once the output shows `Claude Code`, 2.5 s later and
800 ms apart, as Node does; anything else goes to Node) de-duplicates like `findActiveSessionByConfig`,
starts `$SHELL -l` on a PTY (`server/src/pty.rs`), types Node's line once the shell is quiet
(`server/src/launch_line.rs`: `-n` title or `<folder> #n`, the resume line, the status-line tap
when its script is in HOME), records originalSessionId's alias and `launchResumeId` and adds
the connecting card; hooks go to the Rust store only (`{ok:true}`), where Priority 1 re-keys the
card; the WebSocket relay serves those terminals' subscribe, input, resize and output (base64)
itself and passes every other frame to Node. Rust's cards are announced as `session_update` on plainly local
sockets (a new card at once, a hook's update held 250 ms and merged, `replacesId` kept; remote
sockets get none from Rust, failing closed); a re-key records the alias and moves the card's
rows (`migrateSessionId`); a terminal exit unlinks the card (`registerTerminalExitCallback`). `switched-compare.sh` (SCRATCH_DIR) runs the terminal
scenario (two launches, an exit, a resume of the ended card, two startup-command restores, a plain launch
whose `#n` shows the untitled restore took a name, a startup request that de-duplicates, a paced restore of six whose fakes hold their first hook: four typed,
the opened one next, the last once a slot frees) on plain Node and on switched Rust with the stubs first on PATH, a profile-free shell
and a scratch HOME, and diffs every session field (paths under the two homes and real pids
excepted; times within 5 ms share a label, since Node reads the clock twice per handler), the arguments each launch passed to the fake (it prints them), each
session's last `session_update` and whether one carried `replacesId`, and both SQLite files
(`LABEL_IDS=1 db-compare.mjs`). It matches (a hook within 5 ms of the next card's creation can still share a time label: rarely, rerun);
typing a startup line untitled, storing `claude` as its command or skipping the model scrub fails it, as do a fifth
restore slot, no promotion on subscribe, no release on the first hook and no `startHeard` mark, and dropping the `replacesId` from updates, dropping the ended card's `isHistorical` fails it.

Known gap until P5: axum matches paths exactly, Express case-insensitively and with a trailing
slash, so `/api/Agenda/` still reaches Node, which has its own copy of the data.

Files (`project_files.rs`, `file_index.rs` in the server crate; `files.rs`, `file_cache.rs` in the app): every
`/api/files/*` route, the cached and watched index included. `offline-compare.sh files` runs Node's own path checks,
search, grep and index against the port; `files-live.sh` sends the same requests to both servers over the same tree and
compares answers, folders and what was opened (the real `open` never runs).

Lists (`command_index.rs`, `command_usage.rs`, `known_projects.rs`, `prompt_search.rs`; `lists.rs` and `history.rs` in the
app): the `/` lists, known projects, prompt history and search. `offline-compare.sh commands`, `lists-live.sh`. The
built-in commands come from Node's own list (`builtin-commands.mjs` writes `server/data/builtin_commands.json`).

Uploads and conditional answers (`uploads.rs`, `send.rs`; `uploads.rs` and `gate.rs` in the app): note media, prompt
images and videos, terminal files, ranges and ETags, SSH keys, resume command. `offline-compare.sh uploads`,
`uploads-live.sh`. The same run covers the gate: a request is Rust's only when it comes from this computer, names a
loopback Host, is same-origin and no password is set. The sign-in state is asked again before the gate opens; a body
whose gate closes while it is read is refused; a socket's first frame waits for the check, and a socket ends when a
password is set.

Conversations (`chat.rs`, `chat_page.rs`, `transcript.rs`, `changes.rs`, `diff.rs`, `context.rs`, `usage.rs`,
`subagent_page.rs`, `secrets.rs`, `jsonl.rs`; `conversation.rs` in the app): chat, transcript, changes, context, usage and
subagent pages, with `chat_grew`. `offline-compare.sh conversation`, `conversation-live.sh` (`lease` also waits out the
minute a chat is watched for).

Idle sleep and history resume (`idle.rs`, `memory.rs`, `history_resume.rs`, `session_matcher` folds and
`session_restart` split healing in the server crate; `idle.rs`, `settings.rs`, `reopen.rs` in the app): the sleep setting
and pass, sessions to close, memory, disk, the replay-buffer setting, and reopening a Claude session that is only in the
history. `offline-compare.sh sleep`, `sleep-live.sh` (both clocks are moved on: `clock.mjs`, `LITEPLUS_SKEW`, debug builds
only). Split healing is compared offline only. Accepted or interim: `centralSessions` is always false (config slice); a
queue copy that cannot be read counts as armed; a Codex conversation's history resume is Node's; the disk cache runs on a
monotonic clock; an id with control characters is refused before it can reach a typed line; `LITEPLUS_*` never reach a
terminal; whole-list answers and the capacity count only Rust's half, a Rust sleep PUT does not update Node's own copy of
the setting, and presence is not told of folds (all until the WebSocket hub); `ps` is found on PATH; a body-less POST from
another localhost port is answered, as Node does.

Every random compare uses a generator with a full period. Until Dec 2 2026 eight of them shared
`(seed * 1103515245 + 12345) % 2 ** 31` in doubles, which loses low bits and falls into a cycle of 10,466 draws: more
cases were the same cases again.

Accepted differences in these four slices: an upload's name cut inside a surrogate pair; a chunked upload over the limit
gets 413; only IMF dates count in conditional requests; trailing-slash and relative project paths go to Node; a file that
cannot be read while it streams is 500; media under a dot-folder is served (Node answers 500); an upload folder must be
this user's own; a rewritten path (`//`, `/./`) is 404 and a request without Host 400; a gzip or other-charset hook goes to
Node; a live card that is not Claude's has no resume command (404); JSON nested deeper than 512; timestamps that are not
ISO in a transcript; a replaced transcript's usage starts over; only regular files are read; a kept tally or index moves to
the front when it is used; lone surrogates in paths; a chat's growth is noticed by 25 ms looks and told 75 ms later; a
cost is hidden when the runtime folder's parent is writable by others; a diff's 100 ms limit is wall time; a transcript
over 512 MB is judged by bytes and a line over 64 MB is skipped; a terminal Node runs has no size in `context-usage`; a
password-change body over 64 KB is 413; repeated Origin or Sec-Fetch-Site headers go to Node. While a password is set
everything is Node's (P4).


Launching (`launch_kinds.rs`, `codex_models.rs`, `codex_ready.rs`, `launch_line.rs`, `launch.rs` in the app): every
`POST /api/terminals`, for Claude, Codex, OpenCode, Antigravity and a plain command, local, over `ssh` and in tmux, and the
resume, restart, fork, clone and popups of those agents. `offline-compare.sh launch` and `ready`, `launch-live.mjs` (fake
agents only; run alone, it opens up to 75 terminals). A central's card is launched and relaunched plain.

Lines a shell is typed (`shell_words.rs`): Node edits them as text, quoted text included, and can leave half of a quoted
title or prompt for the shell to run. Here quoted text is hidden from the editors, the result is read back as the shell
reads it, and it is typed only when every word of it is one of the given line's, the title, or the app's own; otherwise a
relaunch types the line as it was given when its bare name would lose what holds the agent back, types nothing (409) when that line would also go on with another conversation, and otherwise starts from the agent's bare name; a launch types its command as it was given. A line that cannot be made plain as below is not typed; nor is one over 1,000 bytes to another computer's shell that shows no prompt. A command read from `ps` (a
hook's `startup_command`) of an agent keeps only known flags with plain values, and no flag that loosens it when one that holds it back is lost;
of anything else nothing is kept. Control characters are never typed, and every
shell gets one ASCII line without `!` (a word with more is spelt with `printf`, which drops line ends at its end): oh-my-zsh's
space key expands `!` inside a quoted text. A line over 1,000 bytes waits for the shell's line editor, because the kernel cuts it.
`relaunch-compare.mts` states each difference; the unit tests hold what was proven to break out of Node's lines.

The socket, presence and the window's own state (`hub.rs`, `ws.rs`, `desk.rs`, `rooms.rs`, `queue_routes.rs`, `queues.rs`,
`snippets.rs` in the app; `presence.rs`, `queue_write.rs`, `snippets.rs`, `workspace.rs` in the server crate): the snapshot
and every broadcast, control, claims, the workspace's save and load, clear-all, rooms, the queue and what it sent, and the
saved prompts. `offline-compare.sh presence` and `queue`, `hub-live.sh`.


Accepted differences in these slices: `replay` sends nothing (Node sends events without a `type`, up to 500 full cards);
presence says 127.0.0.1, and Rust's and Node's lists are apart until P4; the queue and saved prompts are Rust's own file in
switched mode; a room list is also sent on to Node; a body that is not JSON and an undecodable id get a JSON 400 (Node: an
HTML page with a stack); no permessage-deflate (P4); output between a subscribe and its replay is neither lost nor
doubled; a client that reads nothing is let go of after two missed beats (Node keeps it); a request goes on when its caller
hangs up, as in Node, where each runs to its end; `terminal_closed` always says `exited`; a claim on an id with no card
stays listed, as in Node; a resumed or restored Codex's API key is exported under its own name (Node: Anthropic's); the
folder of a remote resume, reconnect, fork or clone is quoted; `--resume '<id>'` is stripped whole and `--fork-session`
does not take the flag behind it; an id that is more than letters, digits, `-` and `_` is not typed; the Codex trust check
also reads quoted and attached flags. As Node does it: an SSH password and an API key are typed after a prompt or its time
limit, an ops shell has the API key, and any loopback port counts as same-origin. Until the switch-over: the terminal list
and limit do not see Node's terminals, the last username is each server's own (scrollback over a restart: see Restart memory below).

Reading the screen (`vt/`, `interruption.rs`, `btw.rs`, `suggestion.rs`, `input_box.rs`, `screen_marks.rs` in the server
crate; `readers.rs` in the app): the terminal emulator (the pieces of xterm.js 5.5 Node renders with) and what is read off
it: a failure banner (`interruption`), a `/btw` answer (`btwAnswers`), Claude's suggested next prompt (`promptSuggestion`)
and `POST /api/terminals/:id/take-input`. `vt-compare.mts` (screens), `readers-compare.mts` (the readers, their timers and
what was typed), `readers-live.sh` (a fake Claude with an input box, on Node and on the front door, about two minutes).
Accepted differences: a repeat (`REP`) draws at most 4M characters per screen, and the counts of inserting, deleting and
scrolling lines and of tab stops are capped, where Node hangs; an image is taken only from a folder (and as a file) of this
user's, so another user's `/tmp/claude-queue-images` is refused; a failure is put on the card on the terminal's own thread.
As in Node: each new failure line is told at once (only the same line is held back for 60 s), and two takes at once both
read and clear the box.
Hook statistics (`hook_stats.rs` in the server crate; `hook_counts.rs` in the app): in switched mode every hook that
passes validation (HTTP or the queue file) is counted as `hookStats.ts` counts it, `GET /api/hook-stats` and `POST
/api/hook-stats/reset` answer from Rust for a plainly local request, and a hook that changed a card sends `hook_stats`,
at most once a second with the latest held back, as `wsManager.broadcast` throttles it. Checks: `offline-compare.sh
hookstats` (5,000 random sequences, 52,507 snapshots, as `processHookEvent` reads `hook_sent_at`: strings, arrays,
booleans) and `hookstats-live.sh` (25 match). Delivery latency and processing time are measured, so the live check
compares them only to the second and by shape. As in Node: a hook sent with a future time counts as 0 ms late. The same check shows `POST /api/reset` needs no port: the original's `clearBrowserDb` reaches the dashboards through
the socket relay. The other settings routes stay the original's until it is removed (P5): `GET /api/config`, the hooks
status/install/uninstall and the alert levels read and write the same files and send nothing a dashboard misses.

Keep-awake (`keep_awake.rs` in the server crate and in the app): in switched mode the saved mode
(`server-config.json` `keepAwake`) is read at start, one holder process (`caffeinate -i -s -w <pid>`, or
`systemd-inhibit`/PowerShell elsewhere) runs while awake, the sessions are re-checked on every card update or
removal (on the keep-awake thread, never under the caller's locks) and once a minute, and `GET`/`POST
/api/config/keep-awake` answer for a plainly local request; a body that is not a JSON object or list is the
original's to refuse. Each accepted mode is also sent to the original, which runs beside Rust and read the same saved mode at its start: else it would hold the computer awake after Rust let go. Check: `keepawake-live.sh` (32 match) with a fake `caffeinate` first on PATH: the script
refuses to run otherwise, and stops only the holders it logged.

Restart memory (`session_snapshot.rs` in the server crate, `snapshot.rs` in the app): in switched mode the cards are
saved every 10 s and at a clean quit (SIGTERM or Ctrl-C), in Node's snapshot shape, to `liteplus-sessions.json` in the
data folder, and loaded at start before the hook queue is read, which resumes at the saved offset (no further than the
file's end) instead of at its end. The load is Node's `loadSnapshot` step for step: only dashboard-terminal cards
(`source: 'ssh'`) come back, idle, their terminal gone and a `ServerRestart` event added; floating popups and forks stay
out; running subagents end; a `null` card, a pendingResume entry of `null`, or `events`/`subagents` it cannot push to or
map stops it where Node throws, keeping the cards already restored. The event counter continues the saved one. At a
clean quit each card's live screen goes to `liteplus-scrollback/<sessionId>.bin` (folder 0700, files 0600, written to a
temporary name and renamed; files of cards no longer there removed); the restore's clear hands it out once (a live ring
wins and the file is always taken), and closing the card deletes it. At the quit signal, as Node's
graceful shutdown does, the periodic save and the hook reader stop first, then the cards (their queue offset read under
the reader's lock, so no hook lands between the two) and the screens are saved, and only then do open connections get 2 s
and the terminals close. Own file names beside Node's, as the original
still saves its own snapshot in that folder until P5. Accepted differences: the title counters are written in name order
(Node: first-use order), and a pendingResume entry keeps only `oldSessionId` and its time (Node keeps any extra field;
Node never writes one), and a card with no `sessionId` gets no saved screen (Node saves it as `undefined.bin`). Checks: `offline-compare.sh snapshot` (5,000 random files a run, incl. broken JSON, wrong
versions, junk cards, key/sessionId mismatches, duplicate ended cards, living and dead pids; 22,000 over five seeds
match) and `restart-live.sh` (front door quit and started on one data folder: the cards and both screens saved, the
terminal card back idle, a hook queued while down read after the start, a closed card's screen gone, the restore given
the saved screen once, a quit with a dashboard connected not held; 14 match). Not checked live: a crash (nothing is saved, as in Node) and an unclean queue
truncation between save and start.

Model lists (`model_catalog.rs` in the server crate, `models.rs` in the app): in switched mode `GET /api/claude/models`
and `GET /api/codex/models` are answered by Rust for a plainly local request. Each asks its CLI through a login shell
as Node does: `claude -p --input-format stream-json …` (Node's probe flags: no settings, hooks, MCP or session file; the
temp folder as cwd; Claude session markers stripped) answers an `initialize` control request, `codex app-server` answers
`initialize` then `model/list`. Rows as Node normalizes them, cached 30 min (Claude) or 5 min (Codex); callers that
arrive during a probe share it; a failed or timed-out probe (15 s, 8 s) gives the last list marked
`stale-memory-cache`, or the same 503 body with nothing cached; `Cache-Control: no-store` on both. Node's readline
also ends a line at CR, U+2028 and U+2029, so a reply with one raw inside a string is cut and never read: kept. Not
matched: the log line's wording, and Node's stdout banner tolerance applies to lines that parse as JSON objects only
(the same). Checks: `offline-compare.sh models` (the two normalizers and Node's real `queryClaudeCli` fed one probe line
through a fake child), 4 seeds × 20,000 match; `models-live.sh` (fake `claude` and `codex` that list, fail, print a
banner first, stay silent or exit; clock moved past each cache's life) 22 checks match on both servers.

CLI sign-in (`cli_auth.rs` in the server crate and in the app): in switched mode `GET /api/cli-auth[?refresh=1]` and
`POST /api/cli-auth/:cli/login` (the LIVE page's "not logged in · Log in" strip, shown in Lite) are Rust's for a
plainly local request. The enabled CLIs come from the data folder's `server-config.json` (Node's spread over its
defaults, then `enabledClis.includes`: a string matches by substring, `null`, a number, a boolean or an object throws).
Each runs `claude auth status` / `codex login status` through a login shell in the home folder, in its own process
group (15 s, then SIGTERM, SIGKILL 5 s later); Node's parsers word for word (JS `\s`, multiline `^`/`$` at CR, LS and
PS, ASCII-only case folding, `lastLine` cut at 200 UTF-16 units); each reading kept 5 min, `?refresh=1` (one value,
exactly `1`) re-reads after 10 s, one run per CLI at a time. The login opens a plain shell in the home folder with a
card (`command` stored as `claude`, as Node's), the asking dashboard in control, and types the fixed line as is
(`claude auth login && exit`, `codex login && exit`: never the Codex flags or the status-line tap). A remote caller (a
phone, with its once-a-minute limit) stays Node's until the phone moves. Not matched: Rust reads `server-config.json` at
each check, Node at its start (the same unless the file is edited by hand while it runs); with a broken
`enabledClis` the login's 500 is JSON, not Express's page; a spawn error's detail wording. Checks: `offline-compare.sh
cliauth` (both parsers and the settings reading) 5 seeds × 20,000 match; `cliauth-live.sh` (fake `claude auth` and
`codex login`: signed in, out, API key, unknown, missing, a run that never ends; three settings files) 15 checks match.
Also left out, no Lite caller: `POST /api/tmux-sessions` and `POST /api/terminals/register` (its only caller, the
Electron PTY host, is gone).

**Home-network HTTPS (plan S3, `LITEPLUS_AUTH=1` only).** With sign-in on, the front door serves TLS on its own port
as Node does (`lanTls.ts`): the first byte of each connection decides (0x16 is a handshake), 30 s for that byte, ALPN
`http/1.1`, TLS 1.2 and 1.3. It uses `lan-tls-{key,cert}.pem` in `$LITEPLUS_DATA_DIR` as they are (Node's files, so the
phone's pin stays), and makes a new P-256 pair there (key 0600, cert 0644) when they are missing, damaged or within 30
days of their end; `AASC_LAN_TLS=0` turns it off. Each request also knows its peer address: a peer that isn't
127.0.0.1 or ::1 is remote. With sign-in off the listener is the old one. Not matched: a record of no known type ends
the connection on both, OpenSSL with an alert, rustls without; a byte flipped inside a certificate's DER (OpenSSL and
x509-parser reject different things). Checks: `offline-compare.sh lan` (pins, keep-or-replace on real files, the shape
of a new certificate) seeds 1–3 × 300 pairs + 600 trials match; `lan-live.sh` (handshakes, ALPN, old TLS, the same
answers and gates over http and https, sockets, junk, silence) 23 checks match.

**Phone pairing (plan S4a and S4b, `LITEPLUS_AUTH=1` only).** With sign-in on, the front door answers `/api/mobile`
itself (`mobileRouter.ts`): the desktop's pairing codes, device list, Allow, Deny, Revoke, rename and sign-out; and the
phone's pair, challenge, session, identify, paths and unpair, with Node's gates (this machine's own page for the
desktop's routes; cross-site 403, JSON only, the password, the login limiter for the phone's). The rules are
`liteplus-server::devices` (`deviceAuth.ts`, `deviceProofs.ts`: codes, pending expiry, single-use challenges, HMAC
proofs, credential epoch) and `::network` (`networkInfo.ts`, `publicAddress.ts`, the Tailscale status parse,
`bindAddress.ts`). Rows go in `mobile_devices` of `$LITEPLUS_DB` with db.ts's DDL; a phone session is the front door's
own token, so its gate lets the phone in. The door then listens where Node would (`AASC_BIND_ADDRESS` / `bindAddress`,
else every interface; a specific address gets a 127.0.0.1 companion; not an IP: exit 78), runs the original on
127.0.0.1 only with its Bonjour off (`AASC_LAN_ADVERTISER=0`, a switch added to `index.ts` for this), and advertises its
own port by `dns-sd -R` under Node's watchdog while a phone could use it. The QR's addresses come from the interfaces
in Node's order, the Tailscale CLI (cached 5 s) and the TLS pin of S3. Left out (plan Q2, paired computers): pairing as
`platform: desktop` (400), the AASC Cloud account (`/enroll` answers `NOT_THIS_MAC` as Node does with no cloud; the
account switch and its no-cloud status are kept), cloud phones and backend codes (`NO_CLOUD`), published addresses
(`/identify` binds to the address the phone reached, or `unbound` behind a forwarded port). Not matched: `online` is
always false and Node's phone path log stays empty (phone sockets are still relayed to the original); Express's
development error page (the door sends the packaged one). Checks: `offline-compare.sh devices` (3000 steps a seed,
interactive, every outcome reached) and `network` 3 seeds × 20,000 match; `mobile-live.sh` (a fake phone on the
home-network address against both servers: pair, Allow, sign in, proofs checked with Node's own `deviceProofs.ts`,
rename, sign-out, unpair, deny, revoke, a password change, the limiter) 112 checks match, 1 known difference shown.

**Folder picker (plan S4c, `LITEPLUS_AUTH=1` only).** The front door answers `GET /api/folders?path=` itself
(`folderRouter.ts`, `homeFolders.ts`): `liteplus-server::folders` resolves the path under the home without and then with
its links, refuses hidden folders, `~/Library` and secret-looking names (`secretPaths.ts`) either way, lists at most 500
subfolders of the first 5000 entries in Node's order (`Intl.Collator` numeric, base strength, through ICU) and answers
404 for anything else or a path over 1024 units. A phone's request first meets the gate's `folders` rule: the written
path must pass, and a phone lists at most 60 a minute (429 `PHONE_RATE_LIMITED`). Not matched: a `path[]=` query (qs
reads it, the door doesn't). Checks: `offline-compare.sh folders` (a made-up home with hidden, secret, linked, looping,
numbered and accented folders and one past the scan limit; every case reached) 4 seeds × 3000 match; `mobile-live.sh`
now lists folders as the phone and the desktop and runs the phone into the budget: 132 checks match.

**Phone reads (plan S5a, `LITEPLUS_AUTH=1` only).** A remote client the gate let through (a paired phone, or a browser
signed in with the password from another machine) now meets Node's visibility gates in the front door
(`liteplus-server::remote_guard` says which: the chat router's, `requireVisibleSession` with its fixed
`/sessions/<name>` routes, `requireVisibleTerminal`, `requireLocalOnly`, the disk route's, the history gates, the note and
upload owners'; `app/src/visibility.rs` looks the ids up, `remoteVisible` with aliases followed), and these routes answer
it themselves instead of handing it to the original (which refuses every remote caller): `/sessions` (shared only),
`/terminals` and `/queues` (of shared sessions), `/presence` (shared holders), `/known-projects` (a phone gets
`filterPhoneKnownProjects`), the model lists, `/db/sessions/:id`, and a shared session's source, transcript, chat,
changes, changed file, context, usage, queue and subagent transcript. For a phone, `liteplus-server::phone_filters`
(`phoneChatFilter.ts`) hides what touched a secret file in the chat, transcripts and changes. The phone table's
`terminal` rule (never an ops shell) is ported. Still the original's for remote callers: writes, prompts, answers,
launches, files, uploads, notes, rooms, alerts and the live socket (S5b–S5d). Checks: `offline-compare.sh
phonefilters` 3 seeds × 20,000 match, every branch reached; `SCRIPT=phone-reads-live.mts mobile-live.sh` (two fake claude
sessions a side with the same transcript, one shared; a phone, then a password browser, read lists, the shared session
and the hidden one, the history and the Mac-only routes; the phone's chat shows the secret call hidden, the browser's
the text) 88 checks match. `phone-harness.mts` holds what both phone live checks share; auth, access, lan and mobile live
still match.

**Phone writes, part 1 (plan S5b, `LITEPLUS_AUTH=1` only).** For a remote client the gate let through, the front door now
answers a shared session's writes itself: title, remark, muted, alerted, pinned, accent colour, character model, AI
popup, the pin order (a remote client names only shared sessions, 404 otherwise, and places only those), the queue,
sent prompts, saved prompts, queue resume, recap, fork and clone (the copy is shared with the client that asked, as
Node's AASC-28), resume, restart and reconnect, kill, removing the card and closing its terminal. Changing what is
shared is the Mac's (403, as Node). A body Node's schema refuses gets Node's 400 (`liteplus-server::session_edits::
body_refusal`: zod 4's messages for the setter and kill schemas, the alert routes' own), and a body that isn't JSON
gets Express's 400 page before any gate refuses, as `express.json()` runs first (`remote_gate.rs` `json_first`,
`local.rs` `express_body`). Still the original's for remote callers: the kill of a card AASC did not start (an outside
agent, a cached pid), typing into a terminal, prompts, answers, launches, presence control and the live socket (S5b
part 2), and S5c–S5d. Checks: `offline-compare.sh setters` 3 seeds × 20,000 match against zod with the route's schemas
(the run stops if the sources no longer hold them), all 21 outcomes reached; `SCRIPT=phone-writes-live.mts
mobile-live.sh` (two fake claude sessions a side, one shared; a phone, then a password browser, write to both, copy the
shared one, then restart, kill and remove) 108 checks match, the Mac sees the same card and queue. phone-reads, mobile,
auth, access, lan, restart, lists, hub and readers live still match.

**Phone writes, part 2a: typing (plan S5b, `LITEPLUS_AUTH=1` only).** `POST /terminals/:id/write` now serves a remote
client the gate let through: the phone table's `type` rule (never an ops shell, 404; only while the terminal's foreground
program is an agent, else 409 `AGENT_NOT_RUNNING`), then `mayTypeInto` (a remote device types only under its own
`x-aasc-client-id`, bound to the sign-in that first used it as `clientBinding.ts` does, and drives the session from
then on; else 409 `CONTROL_HELD`). Checks: `phone-writes-live.mts` now also types as the phone (refused: the fake
claude is no agent process), as a browser with no id, its own id and another sign-in's, into the hidden terminal and a
missing one; the Mac's presence shows the browser driving and the typed text reaches the terminal on both sides; 121
checks match.

**Phone writes, part 2b: prompts (plan S5b, `LITEPLUS_AUTH=1` only).** `POST /sessions/:id/prompt` and `GET
/sessions/:id/prompt/:key` (`promptRouter.ts`, `promptSubmit.ts`) are now the front door's for this Mac and for a remote
client the gate let through; a central's prompt (an `mcp:` client id) is still the original's. The pure rules
(`server/src/prompt_rules.rs`: the zod body, text cleaning, bare pickers, the request digests, the retry and Enter-delay
timings, the unknown-command test, the key cache) answer the route in Node's order: 400s, the key's 409 or a repeat's
202, a missing image, then 409 `AGENT_NOT_RUNNING` / `agent_not_ready` / `awaiting_answer` / `busy`, a card that is
starting (or can be started) holds the prompt, and a remote device without its id gets 423 `control_held`. The door's
`prompt_send.rs` types it: hooks reach the prompt waiting on their terminal (`emitTerminalHook`, also on the user's Esc
Stop), at most two prompts stand in a terminal's line, an interrupt sends Esc and waits for the turn's end, the Enter is
retried while the agent sits idle and a busy agent parks it, and a slash command is watched for "Unknown command". The
phone table's `prompt` rule counts 20 a minute per phone (429 `PHONE_PROMPT_LIMIT` with `retryAfter`). Checks:
`offline-compare.sh prompts` (Node's own functions and zod 4, the schema text guarded) 5 seeds × 20,000 match;
`AGENT_NAMED=1 SCRIPT=phone-prompt-live.mts mobile-live.sh` (the fake claude runs as a re-signed bash copy named claude,
so both servers see an agent in front) sends bad bodies, a picker, the hidden and an unknown session, a missing image,
no device id, taken prompts from the phone, a browser and the Mac, a repeated and a reused key, a slash command, an
answer-first refusal and an interrupt, reads each key's state, checks the terminals and runs out the phone's minute;
47 checks match.

**Phone writes, part 2c: answers (plan S5b, `LITEPLUS_AUTH=1` only).** `POST /sessions/:id/requests/:requestId/answer`
(`requestAnswer.ts`, `answerKeys/`) is now the front door's for this Mac and a remote client the gate let through. The
pure rules (`server/src/answer_rules.rs`: the strict `AnswerSchema`, `cleanTypedAnswer`, and the Claude and Codex key
maps for permissions, single, tabbed and multi-select questions and typed answers) pick the keys; the route answers in
Node's order: 400 `Invalid answer`, 404, 429 `rate_limited` past thirty a minute per device (the phone, else the
sign-in, else the address; this Mac is one), 409 `stale` for another request or a gone card, and for a spinner in the
terminal's tail (the request is dropped for every device), 423 `control_held` for a remote device with no id, 422
`unknown_prompt` / `input_truncated`, 409 `no_terminal`; then it types the keys a step at a time 400 ms apart, clears the
request and announces the card. The phone table's `answer` rule refuses a hidden session (404) and a terminal whose
foreground program is not an agent (409 `AGENT_NOT_RUNNING`). Checks: `offline-compare.sh answers` (Node's own
`answerKeysFor` and `cleanTypedAnswer`, zod 4 with the schema text guarded) 6 seeds × 20,000 match; `AGENT_NAMED=1
SCRIPT=phone-answer-live.mts mobile-live.sh` (the fake claude gained `/permalways` and `/question`) answers a
permission, a question with a typed answer and an always-allowable permission from the phone, a browser and the Mac,
with the refusals above, checks the keys that reached the agent and runs out the phone's minute. A central's
`/sessions/:id/interrupt` and `/keys` stay this Mac's (the original's); a remote caller the gate let through now gets
their own 403 `This Mac only` (after the JSON parse) from the door, checked in the same run: 57 checks match.

**Remote live sockets (plan S5b part 3, `LITEPLUS_AUTH=1` only).** A remote device's socket that the gate let in is now
the hub's own member, with no socket to the original (which refuses every remote device). As `wsManager.ts` does: its
id is dropped when it is this Mac's device's or another sign-in's (it then watches but never types); its snapshot holds
only the shared cards and `hiddenCount`; `presence_update` names only the shared sessions' drivers; a broadcast about
a card, or a queue, sent prompt or busy chat of a session, reaches it only while that session is shared; it subscribes
only to a shared session's terminal (a phone never to an ops shell); it types, resizes and clears only under its own id
while the session is still shared, and a phone types only while an agent runs (else a throttled `terminal_error`); its
queue counts land only on shared cards. Un-sharing sends it `terminal_closed` (`hidden`) and `session_removed` and
re-sends the presence (`revokeRemoteSessionAccess`); revoking or signing out its phone ends the socket at once
(`disconnectDevice`); a password change closes the other sign-ins' sockets with 4001; the device list's `online` is
true while the phone has a socket. Rooms and alerts, which Node cuts per device, are not sent to remote members yet
(S5c). Checks: `AGENT_NAMED=1 SCRIPT=phone-socket-live.mts mobile-live.sh` (`SHOW=1` prints each side's answers)
opens sockets as the phone, a browser, a borrowed id, an anonymous browser and the Mac's own window, and checks each
rule above; 33 checks match.
