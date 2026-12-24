// Starts the Node server from its TypeScript source on a scratch HOME, data folder and hook queue, on
// $PORT (default 3999), and keeps it up until SIGTERM/SIGINT; the scratch folder is removed on exit.
// Never touches the real sessions.db, settings or hook queue. Run: node --import tsx src-tauri/parity/server-scratch.mjs
import { chmodSync, cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const scratch = mkdtempSync(join(process.env.SCRATCH_DIR ?? tmpdir(), 'aasc-parity-'));
for (const dir of ['home', 'data', 'queue', 'bin']) mkdirSync(join(scratch, dir), { recursive: true });
// PARITY_SERVER_CONFIG: the data folder's server-config.json, as a check needs it before the server reads it.
if (process.env.PARITY_SERVER_CONFIG) writeFileSync(join(scratch, 'data', 'server-config.json'), process.env.PARITY_SERVER_CONFIG);
// The server must never see this Mac's real processes (its 20 s scan would turn every running claude
// into a card): ps, pgrep and lsof print nothing here, except the fake agents among a process's own children
// (a close must find the agent in its terminal).
const PGREP = `#!/bin/sh
[ "$1" = -f ] && [ -s "$PARITY_PROCS" ] && { cut -d'|' -f1 "$PARITY_PROCS"; exit 0; }
[ "$1" = "-P" ] || exit 1
for p in $(/usr/bin/pgrep -P "$2"); do case "$(/bin/ps -o command= -p "$p")" in */bin/claude*|*/fdbin/claude*) echo "$p"; ok=1;; esac; done
[ -n "$ok" ]
`;
// A scenario can list processes for the scan in $PARITY_PROCS, one `pid|ppid|tty|cwd|args` a line.
const row = (pid, n) => `grep "^${pid}|" "$PARITY_PROCS" 2>/dev/null | cut -d'|' -f${n}`;
const PS = `#!/bin/sh
case "$1 $2 $3" in "-o args= -p") n=5;; "-o tty= -p") n=3;; "-o ppid= -p") n=2;; esac
[ -n "$n" ] && [ -s "$PARITY_PROCS" ] && grep -q "^$4|" "$PARITY_PROCS" && { ${row('$4', '$n')}; exit 0; }
echo "  PID  PPID TTY      ARGS"
`;
const LSOF = `#!/bin/sh
[ "$1 $2 $3 $4 $5" = "-a -d cwd -Fn -p" ] && [ -s "$PARITY_PROCS" ] && grep -q "^$6|" "$PARITY_PROCS" && { echo "p$6"; printf n; ${row('$6', 4)}; exit 0; }
exit 1
`;
for (const tool of ['ps', 'pgrep', 'lsof']) {
  writeFileSync(join(scratch, 'bin', tool), { ps: PS, pgrep: PGREP, lsof: LSOF }[tool] ?? '#!/bin/sh\nexit 1\n');
  chmodSync(join(scratch, 'bin', tool), 0o755);
}
// Nor this Mac's tmux server (a pane there would get its environment, and the real claude): the fake
// prints what it was asked, runs a new session's command in place without this PTY's terminal id (a
// tmux server's pane has its own environment), and holds an attach open.
writeFileSync(join(scratch, 'bin', 'tmux'), `#!/bin/sh
case "$1" in
  new-session) echo "PARITY-TMUX new-session $2 $3"; exec env -u AGENT_MANAGER_TERMINAL_ID sh -c "$4";;
  attach) echo "PARITY-TMUX attach $2 $3"; exec cat;;
  *) exit 1;;
esac
`);
chmodSync(join(scratch, 'bin', 'tmux'), 0o755);
// Nor a real ssh: the fake prints what it was asked, asks user `pw` for a password (s3cret, three tries), and
// is then a shell that got nothing of this PTY's environment.
writeFileSync(join(scratch, 'bin', 'ssh'), `#!/bin/sh
echo "PARITY-SSH$(for a in "$@"; do printf ' [%s]' "$a"; done) at $([ "$PWD" = "$HOME" ] && echo home) level=$AASC_HOOK_LEVEL"
for a in "$@"; do last="$a"; done
case "$last" in pw@*) n=0; while :; do
  stty -echo; printf "%s's password: " "$last"; IFS= read -r given; stty echo; echo
  [ "$given" = s3cret ] && { echo "Last login: today"; break; }
  n=$((n+1)); echo "Permission denied, please try again."; [ $n -ge 3 ] && exit 255
done;; slow@*) sleep 2; echo "Welcome to the box";; esac
exec env -u AGENT_MANAGER_TERMINAL_ID -u CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN -u AASC_HOOK_LEVEL PARITY_REMOTE=1 /bin/zsh -f
`);
chmodSync(join(scratch, 'bin', 'ssh'), 0o755);
// Nor the real Claude CLI. `claude -p` (summaries) gets a canned answer after PARITY_CLAUDE_DELAY s.
// Interactive (inside a dashboard terminal) it prints PARITY-STUB-CLAUDE and sends the hooks a real
// session would to $PARITY_HOOK_URL: SessionStart (resume with --resume <id>), then for each typed
// line UserPromptSubmit + Stop, and SessionEnd on /exit.
writeFileSync(join(scratch, 'bin', 'claude'), `#!/bin/sh
# The model-list probe (-p --input-format stream-json) goes to a fake that answers it, when a check names one.
[ -n "$PARITY_CLAUDE_MODELS" ] && [ "$1" = "-p" ] && [ "$3" = "stream-json" ] && exec "$PARITY_CLAUDE_MODELS" "$@"
# claude auth … goes to a fake that answers as a check says, when one is named.
[ -n "$PARITY_CLAUDE_AUTH" ] && [ "$1" = auth ] && exec "$PARITY_CLAUDE_AUTH" "$@"
for a in "$@"; do [ "$a" = "-p" ] && { IN=$(cat); sleep "\${PARITY_CLAUDE_DELAY:-1}"; case "$IN" in *PARITY-P-FAIL*) exit 1;; *PARITY-P-EMPTY*) exit 0;; *"--- SESSION"*) printf '%s\\n' "1. Given $(printf '%s' "$IN" | cksum)" "$(for x in "$@"; do printf '[%s]' "$x"; done)" '' '* last';  exit 0;; esac; printf 'Here is the day:\\n- Worked on the parity check\\n2) Wrote the stub\\n'; exit 0; }; done
# PARITY_AGENT_EXE (a copy of bash named claude): run as that, so the terminal's foreground program reads as an agent.
[ -n "$PARITY_AGENT_EXE" ] && [ -z "$PARITY_AS_AGENT" ] && PARITY_AS_AGENT=1 exec "$PARITY_AGENT_EXE" "$0" "$@"
ARGS=$(for a in "$@"; do printf '[%s]' "$a"; done)
SID="" SRC=startup
HOLD="" TRUST="" NOSTART=""
while [ $# -gt 0 ]; do case "$1" in --resume|-r) SID="$2"; SRC=resume; shift;; --parity-hold) HOLD="$2"; shift;; --parity-trust) TRUST=1;; --parity-nostart) NOSTART=1;; --parity-slowdeath) SLOW=1; trap '' TERM HUP;; --parity-noterm) AGENT_MANAGER_TERMINAL_ID="";; esac; shift; done
[ -n "$SID" ] || SID=$(uuidgen | tr 'A-Z' 'a-z')
TTY=$(tty)
hook() {
  printf '{"session_id":"%s","cwd":"%s","transcript_path":"%s/.claude/projects/stub/%s.jsonl","tty_path":"%s","claude_pid":%s,"agent_terminal_id":"%s","permission_mode":"default","hook_event_name":"%s","hook_sent_at":%s000%s}' \\
    "$SID" "$PWD" "$HOME" "$SID" "$TTY" "$$" "$AGENT_MANAGER_TERMINAL_ID" "$1" "$(date +%s)" "$2" |
    curl -s -m 5 -X POST -H 'content-type: application/json' --data-binary @- "$PARITY_HOOK_URL" >/dev/null
}
echo "PARITY-STUB-CLAUDE $SID"
echo "PARITY-STUB-ARGS $ARGS"
[ -n "$PARITY_REMOTE" ] && echo "PARITY-STUB-REMOTE classic=$CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN in $(basename "$PWD")"
[ -n "$AASC_HOOK_LEVEL" ] && echo "PARITY-STUB-LEVEL $AASC_HOOK_LEVEL"
# --parity-trust: Claude's folder-trust question, its words split by cursor moves; waits for Enter.
[ -n "$TRUST" ] && { printf '\\033[1m> 1. Yes,\\033[1CI\\033[1Ctrust this folder\\033[0m\\n'; read -r _; echo "PARITY-TRUSTED"; }
echo "Claude Code (parity stub)"
# Each launch, as typed, for a scenario that checks when it started; --parity-hold N delays the first hook.
echo "$ARGS" >> "$PWD/.parity-launches"
[ -n "$HOLD" ] && sleep "$HOLD"
# --parity-nostart loses the first hook; --parity-noterm sends hooks that name no terminal.
[ -n "$NOSTART" ] || hook SessionStart ",\\"source\\":\\"$SRC\\""
while IFS= read -r line; do
  [ "$line" = "/exit" ] && { hook SessionEnd ',"reason":"prompt_input_exit"'; exit 0; }
  case "$line" in
    /die) exit 1;;
    /noop) continue;;
    /perm) hook PermissionRequest ',"tool_name":"Read","tool_input":{"file_path":"/f"}'; continue;;
    /permalways) hook PermissionRequest ',"tool_name":"Bash","tool_input":{"command":"ls"},"permission_suggestions":[{"type":"addRules"}]'; continue;;
    /question) hook PermissionRequest ',"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Pick","options":[{"label":"Red"},{"label":"Blue"}]}]}'; continue;;
    /permspin) hook PermissionRequest ',"tool_name":"Read","tool_input":{"file_path":"/f"}'; sleep 0.3; echo "* Working (5s - 12 tokens - esc to interrupt)"; continue;;
    /late) sleep 3; echo "* Working (5s - 12 tokens - esc to interrupt)"; continue;;
    /flash) while [ ! -e "$PWD/.flash1" ]; do sleep 0.02; done; echo "* Working (5s - 12 tokens - esc to interrupt)"; while [ ! -e "$PWD/.flash2" ]; do sleep 0.02; done; echo "Do you want to proceed?"; continue;;
    /mid) sleep 2; echo "* Working (5s - 12 tokens - esc to interrupt)"; continue;;
    /long) echo "* Working (5s - 12 tokens - esc to interrupt)"; printf 'x%.0s' $(seq 1 2500); echo; continue;;
    /quiet) hook UserPromptSubmit ',"prompt":"quiet"'; continue;;
    /busy) hook UserPromptSubmit ',"prompt":"busy"'; for i in $(seq 1 80); do echo "tick $i"; sleep 1; done; hook Stop; continue;;
    /ask) hook PreToolUse ',"tool_name":"Read","tool_input":{"file_path":"/f"}'; continue;;
    /spin) echo "* Working (5s - 12 tokens - esc to interrupt)"; continue;;
    /spinask) echo "* Working (5s - 12 tokens - esc to interrupt)"; hook PreToolUse ',"tool_name":"Read","tool_input":{"file_path":"/f"}'; continue;;
    /bash) hook PreToolUse ',"tool_name":"Bash","tool_input":{"command":"ls"}'; continue;;
  esac
  hook UserPromptSubmit ",\\"prompt\\":\\"$line\\""
  echo "answering: $line"
  hook Stop ",\\"last_assistant_message\\":\\"Done: $line\\""
done
[ -n "$SLOW" ] && sleep 1.2
`);
chmodSync(join(scratch, 'bin', 'claude'), 0o755);
process.env.PATH = `${join(scratch, 'bin')}:${process.env.PATH}`;
// resolveCli asks `$SHELL -lc 'command -v claude'`, and a login profile (path_helper) can put the
// real CLI ahead of the stub: that one lookup runs without a profile; anything else gets zsh.
// A dashboard terminal starts `$SHELL -l`: here a zsh that reads no profile (-f), so PATH keeps the
// stubs first and no real CLI can run.
writeFileSync(join(scratch, 'bin', 'login-shell'), '#!/bin/sh\nif [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$@"; fi\nexec /bin/zsh -f\n');
chmodSync(join(scratch, 'bin', 'login-shell'), 0o755);
process.env.SHELL = join(scratch, 'bin', 'login-shell');
// PARITY_STUBS_TO=<dir>: copy the stubs there and stop, for a process that must start terminals
// with them itself (the front door's switched mode).
if (process.env.PARITY_STUBS_TO) {
  cpSync(join(scratch, 'bin'), process.env.PARITY_STUBS_TO, { recursive: true });
  rmSync(scratch, { recursive: true, force: true });
  process.exit(0);
}
Object.assign(process.env, { HOME: join(scratch, 'home'), APP_USER_DATA: join(scratch, 'data'), AASC_TEST_QUEUE_DIR: process.env.PARITY_QUEUE_DIR ?? join(scratch, 'queue'), AASC_NO_PORT_KILL: '1', TZ: 'UTC' });
for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SSE_PORT', 'AASC_DATA_DIR', 'AASC_RUNTIME_DIR', 'AASC_USAGE_DIR']) delete process.env[key];
const root = resolve(import.meta.dirname, '../..');
const { startServer, shutdownServer } = await import(join(root, 'server/index.ts'));
const port = await startServer(Number(process.env.PORT ?? 3999), { appInfo: { version: 'parity', lite: true } });
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
process.env.PARITY_HOOK_URL ??= `http://127.0.0.1:${port}/api/hooks`;
process.stdout.write(`[parity] server on ${port}, scratch ${scratch}\n`);
const stop = async () => { try { await shutdownServer?.(); } finally { rmSync(scratch, { recursive: true, force: true }); process.exit(0); } };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
