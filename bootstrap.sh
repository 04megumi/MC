#!/usr/bin/env sh
set -eu

repository=${MC_LAUNCHER_REPO:-https://github.com/04megumi/MC.git}
branch=${MC_LAUNCHER_BRANCH:-master}
install_directory=${MC_LAUNCHER_DIR:-/opt/mc-portable-launcher}

log() {
  printf '\n[MC Bootstrap] %s\n' "$1"
}

fail() {
  printf '\n[MC Bootstrap] ERROR: %s\n' "$1" >&2
  exit 1
}

[ "$(uname -s)" = Linux ] || fail "This bootstrap script supports Linux only."
[ "$(id -u)" -eq 0 ] || fail "Run with root privileges: curl ... | sudo sh"

if ! command -v git >/dev/null 2>&1; then
  log "Installing Git"
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update
    apt-get install -y ca-certificates curl git
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y ca-certificates curl git
  elif command -v yum >/dev/null 2>&1; then
    yum install -y ca-certificates curl git
  else
    fail "Cannot install Git: no supported package manager found."
  fi
fi

if [ -d "$install_directory/.git" ]; then
  log "Updating the existing launcher checkout"
  git -C "$install_directory" fetch origin "$branch"
  git -C "$install_directory" checkout "$branch"
  git -C "$install_directory" pull --ff-only origin "$branch"
elif [ -e "$install_directory" ]; then
  fail "$install_directory exists but is not a Git checkout. Move it or set MC_LAUNCHER_DIR."
else
  log "Downloading MC Portable Launcher"
  mkdir -p "$(dirname "$install_directory")"
  git clone --branch "$branch" --depth 1 "$repository" "$install_directory"
fi

chmod +x "$install_directory/install.sh" "$install_directory/start.sh"
log "Installing dependencies and starting the panel"
exec "$install_directory/start.sh"
