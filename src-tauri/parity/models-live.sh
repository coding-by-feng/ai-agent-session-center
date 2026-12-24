#!/bin/zsh
# models-live.sh: GET /api/claude/models and /api/codex/models on plain Node and on the front door in switched mode,
# with a fake `claude` probe and a fake `codex app-server` that answer as a check file says (a list, an error, a
# banner first, silence, an exit). SCRATCH_DIR is required; takes about two minutes (one probe times out).
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/models-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3980}; RP=${RUST_PORT:-3981}
[ -d $SP ] && chmod -R u+rwX $SP; rm -rf $SP
mkdir -p $SP/bin $SP/fake $SP/home $SP/data $SP/queue/runtime $SP/queue/usage $SP/scratch $SP/tmp
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
ln -s $(command -v node) $SP/bin/node
unset CODEX_HOME CLAUDE_CONFIG_DIR
# What the fakes say: <side>-<cli>.mode holds one of list, list2, error, banner, silent, exit, none; each probe is logged.
export MODELS_DIR=$SP/fake
cat > $SP/fake/answer.sh <<'SH'
#!/bin/sh
# $1 claude|codex. The side is the server's pid's mode file, else the default.
cli=$1; log="$MODELS_DIR/probes.log"; echo "$cli $PPID $$" >> "$log"
mode=$(cat "$MODELS_DIR/$cli.mode" 2>/dev/null || echo list)
read -r first
case $mode in
  silent) sleep 30; exit 0;;
  exit) exit 3;;
esac
[ "$mode" = banner ] && echo "Welcome to the login shell"
if [ "$cli" = claude ]; then
  case $mode in
    error) echo '{"type":"control_response","response":{"request_id":"aasc-models-1","subtype":"error","error":"not signed in"}}';;
    none) echo '{"type":"control_response","response":{"request_id":"aasc-models-1","subtype":"success","response":{"models":[{"value":"default"}]}}}';;
    list2) echo '{"type":"control_response","response":{"request_id":"aasc-models-1","subtype":"success","response":{"models":[{"value":"fable","resolvedModel":"claude-fable-5-2","displayName":"Fable","description":"newest"}]}}}';;
    *) echo '{"type":"system","subtype":"init"}'; echo '{"type":"control_response","response":{"request_id":"aasc-models-1","subtype":"success","response":{"models":[{"value":"default","displayName":"Default"},{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","description":" Most capable "},{"value":"sonnet","resolvedModel":"claude-sonnet-5-5"},{"value":"x[1m]"}]}}}';;
  esac
  sleep 5
else
  case $mode in
    error) echo '{"id":1,"error":{"message":"no auth"}}'; sleep 5; exit 0;;
  esac
  echo '{"id":1,"result":{"userAgent":"fake"}}'
  read -r initialized; read -r list
  case $list in *'"model/list"'*) ;; *) echo "bad request: $list" >> "$log";; esac
  case $mode in
    none) echo '{"id":2,"result":{"data":[{"id":"h","hidden":true}]}}';;
    list2) echo '{"id":2,"result":{"data":[{"id":"gpt-7","displayName":"GPT-7","isDefault":true}]}}';;
    *) echo '{"id":2,"result":{"data":[{"id":"gpt-6","displayName":" GPT-6 ","description":"fast","isDefault":true},{"id":"gpt-6-mini"},{"id":"secret","hidden":true}]}}';;
  esac
  sleep 5
fi
SH
chmod +x $SP/fake/answer.sh
printf '#!/bin/sh\nexec "%s" claude "$@"\n' $SP/fake/answer.sh > $SP/fake/claude-models; chmod +x $SP/fake/claude-models
printf '#!/bin/sh\n[ "$1" = app-server ] || { echo "fake codex: only app-server" >&2; exit 2; }\nexec "%s" codex\n' $SP/fake/answer.sh > $SP/fake/bin-codex; mkdir -p $SP/fake/bin; mv $SP/fake/bin-codex $SP/fake/bin/codex; chmod +x $SP/fake/bin/codex
export PARITY_CLAUDE_MODELS=$SP/fake/claude-models
export PATH=$SP/fake/bin:$SP/bin:$PATH
export PARITY_SKEW=$SP/skew LITEPLUS_SKEW=$SP/skew; echo 0 > $SP/skew
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
{ lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
(cd $root && TZ=UTC NODE_OPTIONS=--import=$here/clock.mjs PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP SKEW=$SP/skew node $here/models-live.mjs; code=$?
echo "asked of Node by the front door: $(sort $SP/fallback.log 2>/dev/null | sed 's/?.*//' | sort | uniq -c | sort -rn | head -10 | tr '\n' ';')"
grep "bad request" $SP/fake/probes.log && code=1
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
exit $code
