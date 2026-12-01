#!/bin/zsh
# uploads-live.sh [requests] [seed]: note media, prompt uploads and the sign-in gate of plain Node and of the front
# door in switched mode. Node runs from a copy whose upload folders are scratch ones. SCRATCH_DIR is required.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/uploads-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3990}; RP=${RUST_PORT:-3991}
[ -d $SP ] && chmod -R u+rwX $SP; rm -rf $SP
mkdir -p $SP/work $SP/bin $SP/home/.ssh $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/data $SP/tmp-node $SP/tmp-rust $SP/copy/src-tauri/parity
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
ln -s $(command -v node) $SP/bin/node
# A server with a password announces itself on the network: not this one.
printf '#!/bin/sh\nexec sleep 600\n' > $SP/bin/dns-sd; chmod +x $SP/bin/dns-sd
unset CODEX_HOME
export PATH=$SP/bin:$PATH
cp -R $root/server $root/src $root/hooks $root/package.json $root/tsconfig*.json $SP/copy/; cp $root/src-tauri/parity/*.mjs $SP/copy/src-tauri/parity/
ln -s $root/node_modules $SP/copy/node_modules
sed -i '' "s#'/tmp/claude-queue-images'#'$SP/tmp-node/claude-queue-images'#" $SP/copy/server/queueImages.ts
sed -i '' "s#\`/tmp/claude-terminal-files#\`$SP/tmp-node/claude-terminal-files#" $SP/copy/server/terminalFilesRouter.ts
grep -q tmp-node $SP/copy/server/queueImages.ts && grep -q tmp-node $SP/copy/server/terminalFilesRouter.ts || { echo "the sources moved"; exit 1; }
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
{ lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
(cd $SP/copy && TZ=UTC PORT=$NP $root/node_modules/.bin/tsx $SP/copy/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/data/rust.db LITEPLUS_TMP=$SP/tmp-rust PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
NS=$(sed -n 's/.*server on .*, scratch //p' $SP/node.log)
NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP NODE_HOME=$NS/home RUST_HOME=$SP/home NODE_DB=$(find $NS/data -name sessions.db) RUST_DB=$SP/data/rust.db \
  NODE_MEDIA=$(dirname $(find $NS/data -name sessions.db))/note-media RUST_MEDIA=$SP/data/note-media NODE_TMP=$SP/tmp-node RUST_TMP=$SP/tmp-rust FALLBACK=$SP/fallback.log \
  node $here/uploads-live.mjs ${1:-400} ${2:-7}; code=$?
echo "asked of Node by the front door: $(sed 's/\(note-media\)\/.*/\1/' $SP/fallback.log 2>/dev/null | sort | uniq -c | sort -rn | head -20 | tr '\n' ';')"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
exit $code
