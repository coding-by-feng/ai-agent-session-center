#!/bin/zsh
# runtime-compare.sh [cases] [seed]: builds runtime_replay and runs runtime-compare.mts on a scratch HOME and data
# folder, with ps, pgrep and lsof stubbed.
set -eu
cd "${0:A:h}/../.."
(cd src-tauri/server && cargo build -q --example runtime_replay)
BIN=$(cd src-tauri/server && cargo metadata --format-version 1 --no-deps | sed 's/.*"target_directory":"\([^"]*\)".*/\1/')/debug/examples/runtime_replay
S=$(mktemp -d "${SCRATCH_DIR:-${TMPDIR:-/tmp}}/aasc-runtime-XXXXXX")
trap 'rm -rf "$S"' EXIT
mkdir -p "$S/home" "$S/data" "$S/bin"
for t in ps pgrep lsof; do printf '#!/bin/sh\nexit 1\n' > "$S/bin/$t"; chmod 755 "$S/bin/$t"; done
HOME="$S/home" APP_USER_DATA="$S/data" PATH="$S/bin:$PATH" node --import tsx src-tauri/parity/runtime-compare.mts "$BIN" "${1:-20000}" "${2:-1}"
