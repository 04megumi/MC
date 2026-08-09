#!/usr/bin/env sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$project_dir"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Install Docker Engine, then run this script again." >&2
  echo "Official guide: https://docs.docker.com/engine/install/" >&2
  exit 1
fi

if [ ! -f .env ]; then
  if command -v openssl >/dev/null 2>&1; then
    generated_password=$(openssl rand -base64 24 | tr -d '\n')
  else
    generated_password="mc-$(date +%s)-change-this-password"
  fi
  sed "s|replace-with-a-strong-password|$generated_password|" .env.example > .env
  chmod 600 .env
  echo "Created .env with a generated launcher password:"
  echo "$generated_password"
  echo "Store this password safely. It is not printed again by the launcher."
fi

mkdir -p data/server data/snapshots data/state data/uploads

if docker compose version >/dev/null 2>&1; then
  docker compose up -d --build
elif command -v docker-compose >/dev/null 2>&1; then
  docker-compose up -d --build
else
  echo "Docker Compose v2 is required. Install the Compose plugin, then retry." >&2
  exit 1
fi

web_port=$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)
web_port=${web_port:-8080}
echo "MC Portable Launcher is starting: http://SERVER_IP:$web_port"

