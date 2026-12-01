#!/bin/zsh
# files-live.sh [changes] [seed]: the project-file routes of plain Node and of the front door in switched
# mode, over twin folder trees. SCRATCH_DIR is required; needs the front door built. `open` is a stub here.
set -u
: ${SCRATCH_DIR:?set SCRATCH_DIR}
here=${0:A:h}; root=${REPO:-${here:h:h}}; SP=$SCRATCH_DIR/files-live; DOOR=${DOOR:-$here/rust/app/target/debug/aasc-server}
NP=${NODE_PORT:-3990}; RP=${RUST_PORT:-3991}
[ -d $SP ] && chmod -R u+rwX $SP; rm -rf $SP; mkdir -p $SP/work $SP/bin $SP/home $SP/queue/runtime $SP/queue/usage $SP/scratch
export PARITY_PROCS=$SP/procs SCRATCH_DIR=$SP/scratch AASC_RUNTIME_DIR=$SP/queue/runtime AASC_USAGE_DIR=$SP/queue/usage
for t in open xdg-open; do cat > $SP/bin/$t <<'STUB'
#!/bin/sh
line="${0##*/}|"; for a in "$@"; do line="$line$a|"; done; printf '%s\n' "$line" >> "$OPENED"
STUB
chmod 755 $SP/bin/$t; done
# NORG=1: no `rg` on the PATH of either, so a search falls back to grep.
ln -s $(command -v node) $SP/bin/node
[ -n "${NORG:-}" ] && export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH=$SP/bin:$PATH
PARITY_STUBS_TO=$SP/stubs $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs
[ "$(command -v open)" = "$SP/bin/open" ] || { echo "stub open not first"; exit 1; }
[ -x $SP/stubs/claude ] || { echo "no stubs"; exit 1; }
{ lsof -ti tcp:$NP -sTCP:LISTEN; lsof -ti tcp:$RP -sTCP:LISTEN; } | grep -q . && { echo "a port is taken"; exit 1; }
(cd $root && OPENED=$SP/work/n.open TZ=UTC PORT=$NP $root/node_modules/.bin/tsx $root/src-tauri/parity/server-scratch.mjs > $SP/node.log 2>&1 &)
(cd $here && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SSE_PORT OPENED=$SP/work/r.open PATH=$SP/stubs:$PATH SHELL=$SP/stubs/login-shell \
  HOME=$SP/home LITEPLUS_SWITCHED=1 LITEPLUS_DB=$SP/rust.db TZ=UTC PORT=$RP RUST_ANYTHING_FALLBACK_LOG=$SP/fallback.log $DOOR > $SP/door.log 2>&1 &)
for i in $(seq 1 60); do grep -q "server on" $SP/node.log && curl -s -m 2 127.0.0.1:$RP/api/health-check >/dev/null && break; sleep 1; done
NODE=http://127.0.0.1:$NP RUST=http://127.0.0.1:$RP WORK=$SP/work node $here/files-live.mjs ${1:-1500} ${2:-7}; code=$?
echo "asked of Node by the front door: $(sort $SP/fallback.log 2>/dev/null | sed 's/?.*//' | uniq -c | sort -rn | grep files | head -20 | tr '\n' ';')"
for p in $NP $RP; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
exit $code
