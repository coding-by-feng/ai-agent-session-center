#!/bin/zsh
# Terminal scenario on plain Node, then on the front door in switched mode, full sessions diffed.
# SCRATCH_DIR is required (stubs, scratch homes and folders go there). Needs the front door built.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
export PARITY_PROCS=$SCRATCH_DIR/parity-procs; rm -f $PARITY_PROCS
here=${0:A:h}; root=${here:h:h}; SP=$SCRATCH_DIR
# The status line's folders: Node's queue folder, and the same two for the front door.
export AASC_RUNTIME_DIR=$SP/parity-queue/runtime AASC_USAGE_DIR=$SP/parity-queue/usage
status_folders() { rm -rf $SP/parity-queue; mkdir -p $SP/parity-queue; mkdir -m 700 $AASC_RUNTIME_DIR $AASC_USAGE_DIR; }
status_folders
rm -rf $SP/fdbin $SP/fdhome $SP/termwork $SP/switched-rust.db*(N) $SP/switched-node.db; mkdir -p $SP/fdhome $SP/termwork
# The scratch Node installs the status-line tap in its HOME at startup; the front door's HOME gets
# the same file, so both type the tap (only its presence is read).
mkdir -p $SP/fdhome/.claude/hooks && : > $SP/fdhome/.claude/hooks/dashboard-statusline.sh
PARITY_STUBS_TO=$SP/fdbin $root/node_modules/.bin/tsx $here/server-scratch.mjs
[ "$(PATH=$SP/fdbin:$PATH command -v claude)" = "$SP/fdbin/claude" ] || { echo "stub claude not first"; exit 1; }
# Never stop what is listening: it may be someone else's server.
{ lsof -ti tcp:3996 -sTCP:LISTEN; lsof -ti tcp:3998 -sTCP:LISTEN; } | grep -q . && { echo "port 3996 or 3998 is taken"; exit 1; }
(cd $root && TZ=UTC PORT=3996 PARITY_QUEUE_DIR=$SP/parity-queue $root/node_modules/.bin/tsx $here/server-scratch.mjs > $SP/node-term.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node-term.log && break; sleep 1; done
FULL=1 BASE=http://127.0.0.1:3996 WORK_DIR=$SP/termwork node $here/terminal-scenario.mjs > $SP/term-node.json 2>&1
sleep 1; sqlite3 "$(ls -td $SP/aasc-parity-*(N) | head -1)/data/data/sessions.db" ".backup $SP/switched-node.db"
lsof -ti tcp:3996 -sTCP:LISTEN | xargs kill 2>/dev/null; sleep 1
rm -rf $SP/termwork; mkdir -p $SP/termwork; status_folders
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/fdbin:$PATH \
  SHELL=$SP/fdbin/login-shell HOME=$SP/fdhome LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/switched-rust.db PARITY_HOOK_URL=http://127.0.0.1:3998/api/hooks \
  TZ=UTC PORT=3998 ./rust/app/target/debug/aasc-server > $SP/fd-switched.log 2>&1 &)
for i in $(seq 1 60); do curl -s -m 2 127.0.0.1:3998/api/health-check >/dev/null && break; sleep 1; done
FULL=1 BASE=http://127.0.0.1:3998 WORK_DIR=$SP/termwork node $here/terminal-scenario.mjs > $SP/term-rust.json 2>&1
lsof -ti tcp:3998 -sTCP:LISTEN | xargs kill 2>/dev/null; sleep 2
pgrep -fl "fdbin/claude" && echo "LEFTOVER stub processes"
# Paths under the two scratch homes and real pids differ by design.
strip() { sed -E 's#"transcriptPath": "[^"]*/(\.claude/projects/stub/[^"]*)"#"transcriptPath": "~/\1"#; s/"cachedPid": [0-9]+/"cachedPid": <pid>/' $1; }
diff <(strip $SP/term-node.json) <(strip $SP/term-rust.json) && echo "switched matches Node"
LABEL_IDS=1 node $here/db-compare.mjs $SP/switched-node.db $SP/switched-rust.db | sed 's/^/db /'
