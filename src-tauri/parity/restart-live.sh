#!/bin/zsh
# restart-live.sh: the front door in switched mode, quit and started again on one data folder: the cards saved and
# loaded (liteplus-sessions.json), the hook queue resumed where it stopped, and each terminal's screen saved at the quit
# and handed out once by the restore (liteplus-scrollback/). Rust only: what a load makes of a saved file is compared with
# Node's by `offline-compare.sh snapshot`. SCRATCH_DIR is required; takes about a minute.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/restart-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
RP=${RUST_PORT:-3986}
[ -d $SP ] && chmod -R u+rwX $SP; rm -rf $SP
mkdir -p $SP/bin $SP/home $SP/data $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/tmp $SP/mq
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
ln -s $(command -v node) $SP/bin/node
unset CODEX_HOME CLAUDE_CONFIG_DIR
export PATH=$SP/bin:$PATH
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
lsof -ti tcp:$RP -sTCP:LISTEN | grep -q . && { echo "port $RP is taken"; exit 1; }
start() {
  (cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
    HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data LITEPLUS_QUEUE_DIR=$SP/mq \
    PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP $DOOR >> $SP/door.log 2>&1 &)
  for i in $(seq 1 90); do curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && return 0; sleep 1; done
  echo "the front door did not start"; return 1
}
# The front door this script started, by its port: quit as a user's quit does (SIGTERM), and waited for.
stop() {
  local pid=$(lsof -ti tcp:$RP -sTCP:LISTEN | head -1)
  [ -n "$pid" ] || return 0
  kill $pid; for i in $(seq 1 60); do kill -0 $pid 2>/dev/null || return 0; sleep 0.5; done
  echo "the front door did not quit"; return 1
}
export RUST=http://127.0.0.1:$RP DATA=$SP/data MQ=$SP/mq/queue.jsonl HOME_DIR=$SP/home WS=$root/node_modules/ws/wrapper.mjs
start || exit 1
STEP=1 node $here/restart-live.mjs > $SP/step1.json; code=$?
# Quit with a dashboard still connected: the saves come first and the quit is not held open by it.
node -e "const {WebSocket}=await import(process.env.WS); const w=new WebSocket(process.env.RUST.replace('http','ws')+'/?clientId=held&label=held'); w.on('error',()=>{}); setTimeout(()=>{},60000)" --input-type=module &
held=$!; sleep 2
if [ $code -eq 0 ]; then t0=$(date +%s); stop || code=1; took=$(( $(date +%s) - t0 )); echo "quit with a client connected took ${took}s"; [ $took -le 10 ] || { echo "NOT REACHED: the quit took over 10 s"; code=1; }; fi
kill $held 2>/dev/null
[ $code -eq 0 ] && { STEP=down node $here/restart-live.mjs < $SP/step1.json || code=1; }
[ $code -eq 0 ] && { start || code=1; }
[ $code -eq 0 ] && { STEP=2 node $here/restart-live.mjs < $SP/step1.json; code=$?; }
stop
grep -E "Snapshot|Saved the terminal|scrollback" $SP/door.log | sed 's/^/  door: /'
for pid in $(cat $SP/agents 2>/dev/null); do ps -p $pid -o command= | grep -q "^sleep 600" && kill $pid; done
exit $code
