#!/bin/zsh
# cliauth-live.sh: GET /api/cli-auth and POST /api/cli-auth/:cli/login on plain Node and on the front door in switched
# mode, with fake `claude auth` and `codex login` that answer as a mode file says. Three settings: claude only, a
# broken enabledClis, both CLIs. SCRATCH_DIR is required; takes about two minutes (one status run times out).
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/cliauth-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3982}; RP=${RUST_PORT:-3983}
[ -d "${SP:?}" ] && chmod -R u+rwX "${SP:?}"; rm -rf "${SP:?}"
mkdir -p $SP/bin $SP/fake/bin $SP/queue/runtime $SP/queue/usage $SP/scratch
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage AUTH_DIR=$SP/fake
ln -s $(command -v node) $SP/bin/node
unset CODEX_HOME CLAUDE_CONFIG_DIR
# <cli>.mode: in, out, apikey, unknown, missing, slow. Every run, and every login, is logged with the server's side.
cat > $SP/fake/auth.sh <<'SH'
#!/bin/sh
cli=$1; shift; echo "$cli $*|$PARITY_SIDE" >> "$AUTH_DIR/runs.log"
case "$*" in
  "auth login"|"login"|"login --device-auth") echo "FAKE-LOGIN $cli $*"; sleep 4; exit 0;;
esac
mode=$(cat "$AUTH_DIR/$cli.mode" 2>/dev/null || echo in)
case $cli:$mode in
  *:missing) echo "sh: $cli: command not found" >&2; exit 127;;
  *:slow) sleep 40; exit 0;;
  *:unknown) printf '\033[2mWarning: config\033[0m\nerror: unknown command\n  \n' >&2; exit 1;;
  claude:in) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}';;
  claude:apikey) echo '{"loggedIn":true,"authMethod":"console"}';;
  claude:out) echo '{"loggedIn":false,"authMethod":"none"}'; exit 1;;
  codex:in) echo "Logged in using ChatGPT";;
  codex:apikey) echo "Logged in using an API key - sk-***abc";;
  codex:out) echo "Not logged in" >&2; exit 1;;
esac
SH
chmod +x $SP/fake/auth.sh
printf '#!/bin/sh\nexec "%s" claude "$@"\n' $SP/fake/auth.sh > $SP/fake/claude-auth; chmod +x $SP/fake/claude-auth
printf '#!/bin/sh\nexec "%s" codex "$@"\n' $SP/fake/auth.sh > $SP/fake/bin/codex; chmod +x $SP/fake/bin/codex
export PARITY_CLAUDE_AUTH=$SP/fake/claude-auth PATH=$SP/fake/bin:$SP/bin:$PATH
export PARITY_SKEW=$SP/skew LITEPLUS_SKEW=$SP/skew
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
code=0
for phase in claude broken both; do
  case $phase in
    claude) cfg='{"enabledClis":["claude"]}';; broken) cfg='{"enabledClis":null}';; both) cfg='{"enabledClis":["claude","codex"]}';;
  esac
  echo 0 > $SP/skew; rm -rf "${SP:?}/home" "${SP:?}/data" "${SP:?}/tmp"; mkdir -p $SP/home $SP/data $SP/tmp; print -r -- $cfg > $SP/data/server-config.json
  { lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
  (cd $root && PARITY_SIDE=node PARITY_SERVER_CONFIG=$cfg TZ=UTC NODE_OPTIONS=--import=$here/clock.mjs PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node-$phase.log 2>&1 &)
  (cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT PARITY_SIDE=rust PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
    HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db LITEPLUS_TMP=$SP/tmp LITEPLUS_DATA_DIR=$SP/data PARITY_HOOK_URL=http://127.0.0.1:$RP/api/hooks TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door-$phase.log 2>&1 &)
  for i in $(seq 1 60); do grep -q "server on" $SP/node-$phase.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
  NS=$(sed -n 's/.*server on .*, scratch //p' $SP/node-$phase.log)
  PHASE=$phase NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP NODE_HOME=$NS/home RUST_HOME=$SP/home SKEW=$SP/skew node $here/cliauth-live.mjs || code=1
  for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
  for i in $(seq 1 20); do { lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . || break; sleep 0.5; done
done
echo "asked of Node by the front door: $(sed 's/?.*//' $SP/fallback.log 2>/dev/null | grep cli-auth | sort | uniq -c | tr '\n' ';')"
exit $code
