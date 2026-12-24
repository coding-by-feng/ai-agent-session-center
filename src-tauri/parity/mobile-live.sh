#!/bin/zsh
# mobile-live.sh: phone pairing (plan S4b) on plain Node and on the front door with LITEPLUS_AUTH=1, both bound to this
# Mac's home-network address (LAN, default en0's or en1's) plus the 127.0.0.1 companion, with no Bonjour
# advertisement. The fake phone (mobile-live.mts) calls the home-network address. SCRATCH_DIR is required.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/mobile-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3992}; RP=${RUST_PORT:-3993}
LAN=${LAN:-$(ipconfig getifaddr en0 || ipconfig getifaddr en1)}
[ -n "$LAN" ] || { echo "no home-network address: set LAN"; exit 1; }
[ -d "${SP:?}" ] && chmod -R u+rwX "${SP:?}"; rm -rf "${SP:?}"
mkdir -p $SP/bin $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/home $SP/data $SP/tmp
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
ln -s $(command -v node) $SP/bin/node
export PATH=$SP/bin:$PATH PARITY_SKEW=$SP/skew LITEPLUS_SKEW=$SP/skew
echo 0 > $SP/skew
# AGENT_NAMED=1: the fake claude runs as a bash copy named claude, so both servers see an agent in front.
[ -n "${AGENT_NAMED:-}" ] && { mkdir -p $SP/agent && cp /bin/bash $SP/agent/claude && chmod u+w $SP/agent/claude && codesign -f -s - $SP/agent/claude 2>/dev/null && export PARITY_AGENT_EXE=$SP/agent/claude; }
# Both servers: only this address and loopback, no Bonjour, no other pairing settings from the environment.
export AASC_BIND_ADDRESS=$LAN AASC_LAN_ADVERTISER=0
unset AASC_PHONE_PAIRING AASC_PUBLIC_ADDRESS AASC_TRUST_PROXY
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN; done | grep -q . && { echo "a port is taken"; exit 1; }
(cd $root && TZ=UTC NODE_OPTIONS=--import=$here/clock.mjs PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$NP/api/health-check >/dev/null && break; sleep 1; done
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_AUTH=1 LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
code=0
NODE=$NP RUST=$RP LAN=$LAN ROOT=$root $root/node_modules/.bin/tsx $here/${SCRIPT:-mobile-live.mts} || code=1
echo "listening: node $(lsof -nP -iTCP:$NP -sTCP:LISTEN | awk 'NR>1{print $9}' | sort -u | tr '\n' ' ')| door $(lsof -nP -iTCP:$RP -sTCP:LISTEN | awk 'NR>1{print $9}' | sort -u | tr '\n' ' ')"
echo "door's original on: $(lsof -nP -a -p $(pgrep -P $(lsof -ti tcp:$RP -sTCP:LISTEN | head -1) | head -1) -iTCP -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $9}' | sort -u | tr '\n' ' ')"
echo "door rows: $(sqlite3 $SP/rust.db 'select status, count(*) from mobile_devices group by status' 2>&1 | tr '\n' ' ')"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
for i in $(seq 1 20); do { lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . || break; sleep 0.5; done
exit $code
