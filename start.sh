#!/usr/bin/env sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

printf '\n[MC Launcher] One-command startup\n'

if [ "$(uname -s)" = Darwin ] && ! docker info >/dev/null 2>&1; then
  if ! command -v open >/dev/null 2>&1; then
    printf '[MC Launcher] Docker Desktop is not running.\n' >&2
    exit 1
  fi
  printf '[MC Launcher] Starting Docker Desktop...\n'
  open -a Docker
  attempts=0
  until docker info >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 90 ]; then
      printf '[MC Launcher] Docker Desktop did not become ready in time.\n' >&2
      exit 1
    fi
    sleep 2
  done
fi

exec "$project_dir/install.sh"
