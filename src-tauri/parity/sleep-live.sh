#!/bin/zsh
# sleep-live.sh [seed]: idle sleep, sessions to close, memory, disk and history resume on plain Node and on the front door in switched
# mode, with both clocks moved on. SCRATCH_DIR is required; takes about 2 minutes.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/sleep-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3990}; RP=${RUST_PORT:-3991}
[ -d $SP ] && chmod -R u+rwX $SP; rm -rf $SP
mkdir -p $SP/bin $SP/home $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/tmp
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
ln -s $(command -v node) $SP/bin/node
unset CODEX_HOME CLAUDE_CONFIG_DIR
export PATH=$SP/bin:$PATH
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
# Memory is read off the real process table, and from nothing else here.
REAL_PS='#!/bin/sh
[ "$1 $2" = "-axo pid=,ppid=,rss=" ] && { [ -e "$PARITY_PS_FAIL" ] && exit 1; exec /bin/ps "$@"; }
exec "$(dirname "$0")/ps.stub" "$@"'
real_ps() { mv $1/ps $1/ps.stub && print -r -- "$REAL_PS" > $1/ps && chmod +x $1/ps; }
export PARITY_SKEW=$SP/skew LITEPLUS_SKEW=$SP/skew PARITY_PS_FAIL=$SP/ps-fail
real_ps $SP/stubs; mkdir -p $SP/data $SP/home/.claude/hooks
# Node's own start installs the status-line script in its home.
cp $root/hooks/dashboard-statusline.sh $SP/home/.claude/hooks/
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
{ lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
(cd $root && TZ=UTC NODE_OPTIONS=--import=$here/clock.mjs PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
NS=$(sed -n 's/.*server on .*, scratch //p' $SP/node.log)
real_ps $NS/bin
NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP NODE_HOME=$NS/home RUST_HOME=$SP/home NODE_DATA=$NS/data RUST_DATA=$SP/data NODE_DB=$(find $NS/data -name sessions.db) RUST_DB=$SP/rust.db \
  WS=$root/node_modules/ws/wrapper.mjs node $here/sleep-live.mjs ${1:-7}; code=$?
echo "asked of Node by the front door: $(sort $SP/fallback.log 2>/dev/null | sed 's/?.*//; s#sessions/[^/]*#sessions/:id#' | sort | uniq -c | sort -rn | head -30 | tr '\n' ';')"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
exit $code
