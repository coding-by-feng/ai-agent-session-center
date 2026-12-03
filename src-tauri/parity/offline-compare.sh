#!/bin/zsh
# offline-compare.sh files|commands|uploads|conversation|sleep|presence|launch|ready|queue|readers|vt|hookstats|snapshot|models|cliauth|auth|access|lan|devices|network|folders|phonefilters|setters|prompts|answers [cases] [seed]: builds that replay and runs its compare
# on a scratch HOME and data folder.
set -eu
here=${0:A:h}; root=${REPO:-${here:h:h}}; what=$1; shift
case $what in files|commands|uploads|sleep|presence|launch|ready|queue|readers|hookstats) cases=20000 ;; conversation|vt) cases=1000 ;; snapshot) cases=5000 ;; models|cliauth|auth|access) cases=20000 ;; lan) cases=300 ;; devices) cases=3000 ;; network) cases=20000 ;; folders) cases=3000 ;; phonefilters|setters|prompts|answers) cases=20000 ;; *) echo "files, commands, uploads, conversation, sleep, presence, launch, ready, queue, readers, vt, hookstats, snapshot, models, cliauth, auth, access, lan, devices, network, folders, phonefilters, setters, prompts or answers"; exit 1 ;; esac
(cd $here/../server && cargo build -q --example ${what}_replay)
bin=$(cd $here/../server && cargo metadata --format-version 1 --no-deps | sed 's/.*"target_directory":"\([^"]*\)".*/\1/')/debug/examples/${what}_replay
S=$(mktemp -d "${SCRATCH_DIR:-${TMPDIR:-/tmp}}/aasc-$what-XXXXXX"); K=
trap 'chmod -R u+rwX "$S"; rm -rf "$S" $K' EXIT
mkdir -p $S/home $S/data $S/w
unset CODEX_HOME CLAUDE_CONFIG_DIR
# The last arguments: the folder it works in, and for the known projects one whose path the project-folder
# encoding can be undone for.
more=($S/w)
case $what in
  uploads) more=($S/data) ;;
  vt) more=() ;;
  commands) K=$(mktemp -d /private/tmp/aascXXXXXX); more=($S $K) ;;
esac
cd $root
HOME=$S/home APP_USER_DATA=$S/data node --import $root/node_modules/tsx/dist/loader.mjs $here/$what-compare.mts $bin ${1:-$cases} ${2:-1} $root $more
