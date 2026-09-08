#!/usr/bin/env sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$project_dir"

log() {
  printf '\n[MC Launcher] %s\n' "$1"
}

fail() {
  printf '\n[MC Launcher] ERROR: %s\n' "$1" >&2
  exit 1
}

as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    fail "This step needs root privileges. Run as root or install sudo."
  fi
}

load_os_release() {
  [ -r /etc/os-release ] || fail "Cannot detect Linux distribution: /etc/os-release is missing."
  # The file is supplied by the operating system and contains shell-compatible values.
  # shellcheck disable=SC1091
  . /etc/os-release
  os_id=$(printf '%s' "${ID:-unknown}" | tr '[:upper:]' '[:lower:]')
  os_like=$(printf '%s' "${ID_LIKE:-}" | tr '[:upper:]' '[:lower:]')
}

install_tencent_docker() {
  log "Installing Docker Engine for ${PRETTY_NAME:-OpenCloudOS/TencentOS}"

  if command -v dnf >/dev/null 2>&1; then
    rpm_manager=dnf
    as_root dnf install -y ca-certificates curl dnf-plugins-core
    as_root dnf config-manager --add-repo=https://mirrors.cloud.tencent.com/docker-ce/linux/centos/docker-ce.repo
  elif command -v yum >/dev/null 2>&1; then
    rpm_manager=yum
    as_root yum install -y ca-certificates curl yum-utils
    as_root yum-config-manager --add-repo=https://mirrors.cloud.tencent.com/docker-ce/linux/centos/docker-ce.repo
  else
    fail "Neither dnf nor yum is available on this RPM-based system."
  fi

  repo_file=/etc/yum.repos.d/docker-ce.repo
  if [ -f "$repo_file" ]; then
    as_root sed -i 's|https://download.docker.com|https://mirrors.tencentyun.com/docker-ce|g' "$repo_file"
  fi

  if [ "$rpm_manager" = dnf ]; then
    as_root dnf install -y --nobest docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  else
    as_root yum install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
}

install_docker() {
  [ "$(uname -s)" = Linux ] || fail "Install and start Docker Desktop on macOS first."
  command -v systemctl >/dev/null 2>&1 || fail "systemd is required to manage Docker on this server."
  load_os_release

  case "$os_id" in
    opencloudos|tencentos|tencentosserver|tlinux)
      install_tencent_docker
      ;;
    *)
      case " $os_like " in
        *" tencent "*|*" opencloudos "*) install_tencent_docker ;;
        *) fail "Unsupported Linux distribution: $os_id. This launcher targets TencentOS and OpenCloudOS." ;;
      esac
      ;;
  esac
}

docker_complete() {
  command -v docker >/dev/null 2>&1 \
    && docker_user info >/dev/null 2>&1 \
    && docker_user compose version >/dev/null 2>&1
}

root_docker_complete() {
  command -v docker >/dev/null 2>&1 \
    && docker_root info >/dev/null 2>&1 \
    && docker_root compose version >/dev/null 2>&1
}

docker_user() {
  if [ "$(uname -s)" = Linux ]; then
    docker --host unix:///run/docker.sock "$@"
  else
    docker "$@"
  fi
}

docker_root() {
  if [ "$(uname -s)" = Linux ]; then
    as_root docker --host unix:///run/docker.sock "$@"
  else
    as_root docker "$@"
  fi
}

wait_for_docker_daemon() {
  attempts=0
  while [ "$attempts" -lt 30 ]; do
    if docker_root info >/dev/null 2>&1; then
      return 0
    fi
    attempts=$((attempts + 1))
    sleep 2
  done
  return 1
}

show_docker_diagnostics() {
  log "Docker service diagnostics"
  as_root systemctl status docker --no-pager -l || true
  printf '\n'
  as_root journalctl -u docker -n 80 --no-pager || true
  printf '\nDocker CLI connection test:\n'
  docker_root info || true
  printf '\nDocker socket:\n'
  as_root ls -l /run/docker.sock /var/run/docker.sock 2>/dev/null || true
}

if [ "$(uname -s)" = Linux ] && command -v docker >/dev/null 2>&1 && command -v systemctl >/dev/null 2>&1; then
  as_root systemctl start docker >/dev/null 2>&1 || true
fi

if ! docker_complete && ! root_docker_complete; then
  install_docker
fi

if [ "$(uname -s)" = Linux ]; then
  log "Starting Docker and enabling it at boot"
  as_root systemctl daemon-reload
  as_root systemctl enable --now docker
  if ! wait_for_docker_daemon; then
    show_docker_diagnostics
    fail "Docker was installed, but the daemon did not become ready within 60 seconds. See diagnostics above."
  fi
fi

if command -v docker >/dev/null 2>&1 && docker_user info >/dev/null 2>&1; then
  use_root_docker=false
elif command -v docker >/dev/null 2>&1 && docker_root info >/dev/null 2>&1; then
  use_root_docker=true
else
  fail "Docker CLI cannot connect to the running daemon."
fi

run_docker() {
  if [ "$use_root_docker" = true ]; then
    docker_root "$@"
  else
    docker_user "$@"
  fi
}

if ! run_docker compose version >/dev/null 2>&1; then
  fail "Docker is running, but the Compose plugin is unavailable. Reinstall docker-compose-plugin and try again."
fi

select_build_mirrors() {
  official_image=ubuntu:24.04
  mirror_image=m.daocloud.io/docker.io/library/ubuntu:24.04

  if [ -n "${MC_BASE_IMAGE:-}" ]; then
    log "Using configured base image: $MC_BASE_IMAGE"
    return
  fi

  log "Checking the domestic container mirror"
  if run_docker manifest inspect "$mirror_image" >/dev/null 2>&1; then
    MC_BASE_IMAGE=$mirror_image
    case "$(uname -m)" in
      x86_64|amd64) MC_APT_MIRROR=${MC_APT_MIRROR:-tencent} ;;
      *) MC_APT_MIRROR=${MC_APT_MIRROR:-official} ;;
    esac
    export MC_BASE_IMAGE MC_APT_MIRROR
    log "Using accelerated build sources: DaoCloud image mirror + $MC_APT_MIRROR package source"
  else
    MC_BASE_IMAGE=$official_image
    export MC_BASE_IMAGE
    log "Domestic mirror is unavailable; using the official Ubuntu image"
  fi
}

select_build_mirrors

if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  fail "Created .env. Set LAUNCHER_PASSWORD in $project_dir/.env, then run ./start.sh again."
else
  log "Using the existing .env configuration"
fi

launcher_password=$(sed -n 's/^LAUNCHER_PASSWORD=//p' .env | tail -n 1)
if [ "${#launcher_password}" -lt 8 ]; then
  fail "Set LAUNCHER_PASSWORD to at least 8 characters in $project_dir/.env, then run ./start.sh again."
fi

mkdir -p data/server data/snapshots data/state data/uploads data/bedrock

log "Building and starting the web launcher"
run_docker compose up -d --build

web_port=$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)
web_port=${web_port:-8080}
mc_port=$(sed -n 's/^MC_PORT=//p' .env | tail -n 1)
mc_port=${mc_port:-25565}
bedrock_port=$(sed -n 's/^BEDROCK_PORT=//p' .env | tail -n 1)
bedrock_port=${bedrock_port:-19132}
server_ip=$(hostname -I 2>/dev/null | awk '{print $1}')
server_ip=${server_ip:-SERVER_IP}

log "Installation completed"
run_docker compose ps
printf '\nWeb panel: http://%s:%s\n' "$server_ip" "$web_port"
printf 'Minecraft Java: %s:%s (TCP)\n' "$server_ip" "$mc_port"
printf 'Minecraft Bedrock/iOS: %s:%s (UDP)\n' "$server_ip" "$bedrock_port"
printf 'Logs: docker compose logs -f\n'
