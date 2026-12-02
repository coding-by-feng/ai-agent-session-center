#!/bin/zsh
# launch-live.sh: every kind of launch and relaunch on plain Node and on the front door in switched mode, with fake
# codex, opencode, agy, claude, ssh and tmux. SCRATCH_DIR is required; takes about 4 minutes.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/launch-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3988}; RP=${RUST_PORT:-3989}
rm -rf $SP; mkdir -p $SP/bin $SP/agents $SP/home $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/tmp $SP/data
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage PARITY_AGENT_SH=$here/agent-stub.sh
ln -s $(command -v node) $SP/bin/node
for v in ${(k)parameters[(I)*_API_KEY]} CODEX_HOME CLAUDE_CONFIG_DIR AASC_HOOK_LEVEL AASC_CODEX_DAEMON AASC_CODEX_ALT_SCREEN; do unset $v; done
cc -O1 -o $SP/agents/codex $here/agent-stub.c && for n in opencode agy gemini; do cp $SP/agents/codex $SP/agents/$n; done || exit 1
export PATH=$SP/agents:$SP/bin:$PATH
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
for n in claude ssh tmux; do [ -x $SP/stubs/$n ] || { echo "no stub $n"; exit 1; }; done
export PARITY_SKEW=$SP/skew LITEPLUS_SKEW=$SP/skew
mkdir -p $SP/home/.claude/hooks; cp $root/hooks/dashboard-statusline.sh $SP/home/.claude/hooks/
{ lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
(cd $root && TZ=UTC NODE_OPTIONS=--import=$here/clock.mjs PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
NS=$(sed -n 's/.*server on .*, scratch //p' $SP/node.log)
NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP NODE_HOME=$NS/home RUST_HOME=$SP/home NODE_DB=$(find $NS/data -name sessions.db) RUST_DB=$SP/rust.db \
  WS=$root/node_modules/ws/wrapper.mjs node $here/launch-live.mjs; code=$?
echo "asked of Node by the front door: $(sort $SP/fallback.log 2>/dev/null | sed 's/?.*//; s#sessions/[^/]*#sessions/:id#' | sort | uniq -c | sort -rn | head -30 | tr '\n' ';')"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
exit $code
