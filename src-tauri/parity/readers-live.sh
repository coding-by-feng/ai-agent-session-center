#!/bin/zsh
# readers-live.sh: what is read off a terminal's screen (a failure, a /btw answer, the suggested next prompt, the input
# box) on plain Node and on the front door in switched mode, with a fake Claude. SCRATCH_DIR is required; about 2 minutes.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/readers-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3992}; RP=${RUST_PORT:-3993}
rm -rf $SP
mkdir -p $SP/bin $SP/home $SP/data $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/tmp-node $SP/tmp-rust $SP/copy/src-tauri/parity
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage PARITY_AGENT_SH=$SP/agent.sh
ln -s $(command -v node) $SP/bin/node
echo "exec $SP/bin/node $here/readers-stub.mjs" > $SP/agent.sh
cc -O1 -o $SP/claude $here/agent-stub.c || exit 1
unset CODEX_HOME CLAUDE_CONFIG_DIR
export PATH=$SP/bin:$PATH
# Node's own files go in a folder of its own: its sources, with those two paths changed.
for d in server src hooks static public package.json tsconfig.json tsconfig.server.json; do [ -e $root/$d ] && cp -R $root/$d $SP/copy/; done
ln -s $root/node_modules $SP/copy/node_modules; cp $root/src-tauri/parity/server-scratch.mjs $SP/copy/src-tauri/parity/
sed -i '' "s#'/tmp/claude-queue-images'#'$SP/tmp-node/claude-queue-images'#" $SP/copy/server/queueImages.ts
sed -i '' "s#\`/tmp/claude-terminal-files#\`$SP/tmp-node/claude-terminal-files#" $SP/copy/server/terminalFilesRouter.ts
grep -q tmp-node $SP/copy/server/queueImages.ts && grep -q tmp-node $SP/copy/server/terminalFilesRouter.ts || { echo "the sources moved"; exit 1; }
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
cp $SP/claude $SP/stubs/claude
{ lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
(cd $SP/copy && TZ=UTC PORT=$NP $root/node_modules/.bin/tsx $SP/copy/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp-rust LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
NS=$(sed -n 's/.*server on .*, scratch //p' $SP/node.log)
rm -f $NS/bin/claude; cp $SP/claude $NS/bin/claude
NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP NODE_HOME=$NS/home RUST_HOME=$SP/home \
  WS=$root/node_modules/ws/wrapper.mjs node $here/readers-live.mjs; code=$?
echo "asked of Node by the front door: $(sort $SP/fallback.log 2>/dev/null | sed 's/?.*//; s#sessions/[^/]*#sessions/:id#' | sort | uniq -c | sort -rn | head -30 | tr '\n' ';')"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
exit $code
