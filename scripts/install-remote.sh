#!/usr/bin/env bash
# install-remote.sh — set up the headless AASC server on this Linux machine in one go (Dec 5 2026).
#
# On the machine itself:
#
#   curl -fsSL https://github.com/coding-by-feng/ai-agent-session-center/releases/latest/download/install-remote.sh | bash
#
# From your own computer, `aasc remote setup you@host` uploads this script and runs it over `ssh -t`.
#
# Steps, each skipped when already done, so running it again upgrades or reports "up to date":
#   1. preflight: Linux x64, curl, Node 22 (an nvm/fnm install is found even in a non-login shell), jq
#   2. download <version>'s ai-agent-session-center-<v>-node22-linux-x64.tgz and its .sha256 from the
#      GitHub release (or take --tarball, already beside its .sha256), and install it with
#      install-server.sh (SHA-256 checked, under ~/.local, no root)
#   3. the dashboard password: a headless server won't start without one, so it asks for it on this
#      terminal (`aasc-server set-password`). It is never an argument and never leaves this machine.
#   4. `aasc-server install-service`: the systemd user unit, started and health-checked
# The last line is `AASC-SETUP-OK <version> <port>`, which `aasc remote setup` reads.
#
# What it can't do for you is printed as a ✗ line with the command to run: installing Node or jq
# (they need your package manager or sudo), `loginctl enable-linger`, and `claude login`.

set -euo pipefail

REPO="coding-by-feng/ai-agent-session-center"
NAME="ai-agent-session-center"
NODE_MAJOR=22
# prepare-electron-release.mjs writes the release's own version here in the copy it publishes,
# so `.../releases/latest/download/install-remote.sh` installs exactly that release.
BAKED_VERSION="__AASC_RELEASE_VERSION__"
INSTALL_ROOT="$HOME/.local/share/aasc-server"
BIN="$HOME/.local/bin/aasc-server"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/$NAME/server-config.json"

ok() { printf '✓ %s\n' "$*"; }
warn() { printf '! %s\n' "$*"; }
fail() {
  printf '✗ %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
Usage: install-remote.sh [--version <x.y.z>] [--tarball <file.tgz>]

  --version   the release to install (default: this script's release, else the latest)
  --tarball   install this file instead of downloading (its .sha256 must sit beside it)
USAGE
}

version=""
tarball=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version | --tarball)
      [ $# -ge 2 ] || fail "$1 needs a value"
      case "$1" in
        --version) version="${2#v}" ;;
        --tarball) tarball="$2" ;;
      esac
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) fail "unknown option: $1 (see --help)" ;;
  esac
done
if [ -n "$version" ]; then
  printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail "--version must look like 2.10.95"
fi

# ── 1. Preflight ─────────────────────────────────────────────────────────────
[ "$(uname -s)" = "Linux" ] || fail "this installs the Linux server; this machine is $(uname -s)"
case "$(uname -m)" in
  x86_64 | amd64) ;;
  *) fail "the release tarball is built for x86_64; this machine is $(uname -m). Use: npm install -g $NAME" ;;
esac
command -v curl >/dev/null 2>&1 || fail "curl is missing. Install it: sudo apt install curl"
ok "$(uname -s) $(uname -m) · $(id -un)@$(hostname)"

# ssh runs a non-login shell, which skips the lines nvm and fnm add to ~/.bashrc.
if ! command -v node >/dev/null 2>&1; then
  if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
    # shellcheck disable=SC1091
    . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1 || true
    nvm use "$NODE_MAJOR" >/dev/null 2>&1 || true
  fi
  for dir in "$HOME/.local/share/fnm" "$HOME/.fnm"; do
    if ! command -v node >/dev/null 2>&1 && [ -x "$dir/fnm" ]; then
      eval "$("$dir/fnm" env 2>/dev/null)" || true
      "$dir/fnm" use "$NODE_MAJOR" >/dev/null 2>&1 || true
    fi
  done
fi
NODE_HINT="curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && . ~/.nvm/nvm.sh && nvm install $NODE_MAJOR"
command -v node >/dev/null 2>&1 || fail "Node $NODE_MAJOR is missing. Install it, then run this again:
    $NODE_HINT"
have="$(node -p 'process.versions.node.split(".")[0]')"
[ "$have" = "$NODE_MAJOR" ] || fail "the server needs Node $NODE_MAJOR; this node is $(node -v). Install $NODE_MAJOR, then run this again:
    $NODE_HINT"
command -v jq >/dev/null 2>&1 || fail "jq is missing (the hook script needs it). Install it, then run this again:
    sudo apt install jq     (or: sudo dnf install jq)"
ok "node $(node -v) · jq $(jq --version 2>/dev/null | sed 's/^jq-//')"

has_systemd=1
systemctl --user show-environment >/dev/null 2>&1 || has_systemd=0

# ── 2. Install (or upgrade) ──────────────────────────────────────────────────
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [ -z "$version" ] && [ -z "$tarball" ]; then
  case "$BAKED_VERSION" in
    __*) # the unpublished copy: ask GitHub for the latest release
      version="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | jq -r '.tag_name // empty')" \
        || fail "couldn't ask GitHub for the latest release"
      version="${version#v}"
      [ -n "$version" ] || fail "GitHub named no latest release"
      ;;
    *) version="$BAKED_VERSION" ;;
  esac
fi

installed=""
[ -L "$INSTALL_ROOT/current" ] && installed="$(readlink "$INSTALL_ROOT/current")"

if [ -n "$version" ] && [ "$installed" = "$version" ] && [ -x "$BIN" ]; then
  ok "aasc-server $version is already installed"
else
  # install-server.sh sits beside this script when `aasc remote setup` uploaded it; with
  # `curl | bash` there is no "beside", so it comes from the same release.
  here="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
  installer="$here/install-server.sh"
  if [ ! -f "$installer" ]; then
    [ -n "$version" ] || fail "no install-server.sh beside this script and no --version to download it from"
    installer="$work/install-server.sh"
    curl -fsSL -o "$installer" "https://github.com/$REPO/releases/download/v$version/install-server.sh" \
      || fail "couldn't download install-server.sh for v$version"
  fi
  if [ -z "$tarball" ]; then
    file="$NAME-$version-node$NODE_MAJOR-linux-x64.tgz"
    url="https://github.com/$REPO/releases/download/v$version/$file"
    printf '↓ %s\n' "$file"
    curl -fsSL -o "$work/$file" "$url" || fail "couldn't download $url. Is v$version a release with the Linux server tarball?"
    curl -fsSL -o "$work/$file.sha256" "$url.sha256" || fail "couldn't download $url.sha256"
    tarball="$work/$file"
  fi
  bash "$installer" "$tarball" >"$work/install.log" 2>&1 || {
    cat "$work/install.log" >&2
    fail "install-server.sh refused; nothing changed"
  }
  version="$(readlink "$INSTALL_ROOT/current")"
  if [ -n "$installed" ]; then ok "upgraded aasc-server $installed → $version (SHA-256 ✓)"; else ok "installed aasc-server $version (SHA-256 ✓)"; fi
fi

# ── 3. The dashboard password ────────────────────────────────────────────────
if [ -f "$CONFIG" ] && jq -e '.passwordHash // empty | length > 0' "$CONFIG" >/dev/null 2>&1; then
  ok "dashboard password is set"
else
  if [ ! -r /dev/tty ] || ! : </dev/tty 2>/dev/null; then
    fail "a headless server needs a dashboard password, and this run has no terminal to ask on. Run:
    $BIN set-password
then run this again."
  fi
  printf '  A headless server needs a dashboard password (phones and browsers sign in with it).\n'
  "$BIN" set-password </dev/tty || fail "no password was set; run $BIN set-password, then this again"
  ok "dashboard password set"
fi

# ── 4. The service ───────────────────────────────────────────────────────────
port="$(jq -r '.port // 3333' "$CONFIG" 2>/dev/null || echo 3333)"
case "$port" in '' | *[!0-9]*) port=3333 ;; esac
if [ "$has_systemd" = 0 ]; then
  warn "no systemd user session here, so no service. Start it yourself: $BIN serve"
elif [ "$installed" = "$version" ] && systemctl --user is-active --quiet aasc-server; then
  ok "service aasc-server is running"
else
  "$BIN" install-service || fail "install-service failed (see above). Logs: journalctl --user -u aasc-server"
fi

# ── What only you can do ─────────────────────────────────────────────────────
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) warn "add ~/.local/bin to PATH (e.g. in ~/.profile): export PATH=\"\$HOME/.local/bin:\$PATH\"" ;; esac
for cli in claude codex; do
  if ! command -v "$cli" >/dev/null 2>&1; then
    warn "$cli isn't installed here; sessions need it (or another agent CLI)"
  fi
done
command -v claude >/dev/null 2>&1 && [ ! -s "$HOME/.claude/.credentials.json" ] && [ ! -s "$HOME/.claude.json" ] \
  && warn "claude may not be signed in: run claude once here and log in"

printf 'AASC-SETUP-OK %s %s\n' "$version" "$port"
