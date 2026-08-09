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

install_debian_docker() {
  log "Installing Docker Engine for ${PRETTY_NAME:-Debian/Ubuntu}"
  as_root apt-get update
  as_root apt-get install -y ca-certificates curl

  docker_installer=$(mktemp /tmp/mc-docker-install.XXXXXX)
  trap 'rm -f "$docker_installer"' 0 HUP INT TERM
  curl -fsSL https://get.docker.com -o "$docker_installer"
  as_root sh "$docker_installer"
  rm -f "$docker_installer"
  trap - 0 HUP INT TERM
}

install_rpm_docker() {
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
  [ "$(uname -s)" = Linux ] || fail "Automatic Docker installation supports Linux only. Install Docker Desktop on macOS."
  command -v systemctl >/dev/null 2>&1 || fail "systemd is required to manage Docker on this server."
  load_os_release

  case "$os_id" in
    ubuntu|debian)
      install_debian_docker
      ;;
    opencloudos|tencentos|tencentosserver|tlinux)
      install_rpm_docker
      ;;
    *)
      case " $os_like " in
        *" debian "*) install_debian_docker ;;
        *" rhel "*|*" centos "*|*" fedora "*) install_rpm_docker ;;
        *) fail "Unsupported distribution: $os_id. Supported: Ubuntu, Debian, OpenCloudOS, TencentOS." ;;
      esac
      ;;
  esac
}

docker_complete() {
  command -v docker >/dev/null 2>&1 \
    && docker info >/dev/null 2>&1 \
    && docker compose version >/dev/null 2>&1
}

root_docker_complete() {
  command -v docker >/dev/null 2>&1 \
    && as_root docker info >/dev/null 2>&1 \
    && as_root docker compose version >/dev/null 2>&1
}

if ! docker_complete && ! root_docker_complete; then
  install_docker
fi

if [ "$(uname -s)" = Linux ]; then
  log "Starting Docker and enabling it at boot"
  as_root systemctl enable --now docker
fi

if docker_complete; then
  use_root_docker=false
elif root_docker_complete; then
  use_root_docker=true
else
  fail "Docker or the Compose plugin is not working after installation."
fi

run_docker() {
  if [ "$use_root_docker" = true ]; then
    as_root docker "$@"
  else
    docker "$@"
  fi
}

if [ ! -f .env ]; then
  if command -v openssl >/dev/null 2>&1; then
    generated_password=$(openssl rand -base64 24 | tr -d '\n')
  else
    generated_password="mc-$(date +%s)-change-this-password"
  fi
  sed "s|replace-with-a-strong-password|$generated_password|" .env.example > .env
  chmod 600 .env
  log "Created .env. Save this management password:"
  printf '%s\n' "$generated_password"
else
  log "Using the existing .env configuration"
fi

mkdir -p data/server data/snapshots data/state data/uploads

log "Building and starting the web launcher"
run_docker compose up -d --build

web_port=$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)
web_port=${web_port:-8080}
server_ip=$(hostname -I 2>/dev/null | awk '{print $1}')
server_ip=${server_ip:-SERVER_IP}

log "Installation completed"
run_docker compose ps
printf '\nWeb panel: http://%s:%s\n' "$server_ip" "$web_port"
printf 'Minecraft: %s:%s\n' "$server_ip" "$(sed -n 's/^MC_PORT=//p' .env | tail -n 1)"
printf 'Logs: docker compose logs -f\n'
