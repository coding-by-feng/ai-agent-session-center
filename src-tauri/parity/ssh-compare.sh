#!/bin/zsh
# ssh-compare.sh [cases] [seed]: builds ssh_replay and runs ssh-compare.mts on a scratch HOME and data
# folder, with ssh, ps, pgrep and lsof stubbed (nothing is ever connected to).
set -eu
cd "${0:A:h}/../.."
(cd src-tauri/server && cargo build -q --example ssh_replay)
BIN=$(cd src-tauri/server && cargo metadata --format-version 1 --no-deps | sed 's/.*"target_directory":"\([^"]*\)".*/\1/')/debug/examples/ssh_replay
S=$(mktemp -d "${SCRATCH_DIR:-${TMPDIR:-/tmp}}/aasc-ssh-XXXXXX")
trap 'rm -rf "$S"' EXIT
mkdir -p "$S/home" "$S/data" "$S/bin"
for t in ssh ps pgrep lsof; do printf '#!/bin/sh\nexit 1\n' > "$S/bin/$t"; chmod 755 "$S/bin/$t"; done
env -u AASC_HOOK_LEVEL HOME="$S/home" APP_USER_DATA="$S/data" PATH="$S/bin:$PATH" node --import tsx src-tauri/parity/ssh-compare.mts "$BIN" "${1:-1500}" "${2:-1}"
