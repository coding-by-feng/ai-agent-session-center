#!/bin/zsh
# auth-live.sh: /api/auth/{status,login,refresh,logout,password} on plain Node and on the front door with
# LITEPLUS_AUTH=1 (Rust's own sign-in), each on its own scratch data folder, the clock moved on through a skew file.
# SCRATCH_DIR is required; takes under a minute.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/auth-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3984}; RP=${RUST_PORT:-3985}
[ -d "${SP:?}" ] && chmod -R u+rwX "${SP:?}"; rm -rf "${SP:?}"
mkdir -p $SP/bin $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/home $SP/data $SP/tmp
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
ln -s $(command -v node) $SP/bin/node
export PATH=$SP/bin:$PATH PARITY_SKEW=$SP/skew LITEPLUS_SKEW=$SP/skew
echo 0 > $SP/skew
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
{ lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
(cd $root && TZ=UTC NODE_OPTIONS=--import=$here/clock.mjs PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_AUTH=1 LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
code=0
NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP SKEW=$SP/skew node $here/auth-live.mjs || code=1
echo "rust's saved hash: $(grep -c '"passwordHash": "[0-9a-f]\{32\}:[0-9a-f]\{128\}"' $SP/data/server-config.json 2>/dev/null) ; mode $(stat -f %Lp $SP/data/server-config.json 2>/dev/null)"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
for i in $(seq 1 20); do { lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . || break; sleep 0.5; done
echo "asked of Node by the front door: $(sed 's/?.*//' $SP/fallback.log 2>/dev/null | grep '/api/auth' | sort | uniq -c | tr '\n' ';')"
exit $code
