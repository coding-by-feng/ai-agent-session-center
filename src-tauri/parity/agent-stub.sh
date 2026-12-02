# The fake codex, opencode and agy of launch-live: prints how it was started, then answers each typed line with the
# hooks a real one would send. `codex --help` answers as $HOME/.parity-codex-help says, and is counted.
NAME=$1; shift
if [ "$1" = --help ]; then
  echo help >> "$HOME/.parity-codex-asked"; MODE=$(cat "$HOME/.parity-codex-help" 2>/dev/null)
  case "$MODE" in fail) exit 1;; slow) sleep 1.5;; none) echo "Usage: codex"; exit 0;; one) echo "      --no-alt-screen"; exit 0;; esac
  printf 'Usage: codex\n      --no-daemon\n      --no-alt-screen\n'; exit 0
fi
ARGS=$(for a in "$@"; do printf '[%s]' "$a"; done | tr '\n\r' '~~')
echo "PARITY-AGENT $NAME $ARGS level=$AASC_HOOK_LEVEL term=${AGENT_MANAGER_TERMINAL_ID:+yes} keys=$(env | grep '_API_KEY=' | sort | tr '\n' ',') classic=$CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN child=$CLAUDE_CODE_CHILD_SESSION remote=$PARITY_REMOTE in $(basename "$PWD") PARITY-END"
echo "$NAME $ARGS" >> "$HOME/.parity-agents"
SID=$(uuidgen | tr 'A-Z' 'a-z')
hook() {
  printf '{"session_id":"%s","cwd":"%s","tty_path":"%s","claude_pid":%s,"agent_terminal_id":"%s","cli_source":"%s","hook_event_name":"%s","hook_sent_at":%s000%s}' \
    "$SID" "$PWD" "$(tty)" "$$" "$AGENT_MANAGER_TERMINAL_ID" "$NAME" "$1" "$(date +%s)" "$2" |
    curl -s -m 5 -X POST -H 'content-type: application/json' --data-binary @- "$PARITY_HOOK_URL" >/dev/null
}
case "$ARGS" in *parity-menu*) printf '\342\200\272 1. Yes, trust this folder\n';; *parity-wait*) sleep 3; printf '\033[1m\342\200\272 \033[0mask anything\n';; *) printf '\033[1m\342\200\272 \033[0mask anything\n';; esac
while IFS= read -r line; do
  case "$line" in /exit) exit 0;; /hello) hook SessionStart ',"source":"startup"'; continue;; '') continue;; esac
  hook SessionStart ',"source":"startup"'
  hook UserPromptSubmit ",\"prompt\":\"$line\""
  hook Stop ",\"last_assistant_message\":\"Done: $line\""
done
