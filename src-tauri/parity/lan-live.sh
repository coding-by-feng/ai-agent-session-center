#!/bin/zsh
# lan-live.sh: home-network HTTPS on the same port (plan S3) on plain Node and on the front door with LITEPLUS_AUTH=1,
# the front door started on a copy of Node's key and certificate (so the same pin). SCRATCH_DIR is required; about
# a minute (one check waits out the 30 s first-byte limit).
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/lan-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3990}; RP=${RUST_PORT:-3991}
[ -d "${SP:?}" ] && chmod -R u+rwX "${SP:?}"; rm -rf "${SP:?}"
mkdir -p $SP/bin $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/home $SP/data $SP/tmp
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
ln -s $(command -v node) $SP/bin/node
export PATH=$SP/bin:$PATH PARITY_SKEW=$SP/skew LITEPLUS_SKEW=$SP/skew
echo 0 > $SP/skew
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN; done | grep -q . && { echo "a port is taken"; exit 1; }
(cd $root && TZ=UTC NODE_OPTIONS=--import=$here/clock.mjs PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$NP/api/health-check >/dev/null && break; sleep 1; done
nodedata=$(sed -n 's/.*server on [0-9]*, scratch \(.*\)$/\1/p' $SP/node.log | head -1)/data
[ -f $nodedata/lan-tls-cert.pem ] || { echo "Node made no certificate in $nodedata"; exit 1; }
cp -p $nodedata/lan-tls-key.pem $nodedata/lan-tls-cert.pem $SP/data/
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_AUTH=1 LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
code=0
NODE=127.0.0.1:$NP RUST=127.0.0.1:$RP CERT=$SP/data/lan-tls-cert.pem node $here/lan-live.mjs || code=1
echo "front door: $(grep -c 'pin ' $SP/door.log) pin line, $(grep -c 'making a new one' $SP/door.log) new certificate; files $(cmp -s $nodedata/lan-tls-cert.pem $SP/data/lan-tls-cert.pem && echo kept || echo CHANGED), key mode $(stat -f %Lp $SP/data/lan-tls-key.pem)"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
for i in $(seq 1 20); do { lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . || break; sleep 0.5; done
exit $code
