#!/bin/sh
set -eu

run_directory=/app/run
geyser_directory="$run_directory/plugins/Geyser"
floodgate_key=/data/server/config/floodgate/key.pem
child_pid=

ensure_floodgate_auth() {
  geyser_config="$geyser_directory/config.yml"
  if [ -f "$geyser_config" ] && grep -q '^[[:space:]]*auth-type:[[:space:]]*online[[:space:]]*$' "$geyser_config"; then
    sed -i 's/^\([[:space:]]*auth-type:[[:space:]]*\)online[[:space:]]*$/\1floodgate/' "$geyser_config"
    echo "Configured Geyser to authenticate Bedrock players through Floodgate."
    return 0
  fi
  return 1
}

stop_child() {
  if [ -n "$child_pid" ] && kill -0 "$child_pid" 2>/dev/null; then
    kill -TERM "$child_pid" 2>/dev/null || true
    wait "$child_pid" 2>/dev/null || true
  fi
  exit 0
}

trap stop_child TERM INT

mkdir -p "$run_directory/plugins" "$geyser_directory"
cp /opt/mc-bedrock/Geyser-ViaProxy.jar "$run_directory/plugins/Geyser-ViaProxy.jar"
if [ ! -f "$run_directory/viaproxy.yml" ]; then
  cp /opt/mc-bedrock/viaproxy.yml "$run_directory/viaproxy.yml"
fi

while :; do
  while [ ! -s "$floodgate_key" ]; do
    echo "Waiting for Floodgate key; start the Fabric server once to generate it."
    sleep 5
  done

  key_signature=$(sha256sum "$floodgate_key" | awk '{print $1}')
  ln -sf "$floodgate_key" "$geyser_directory/key.pem"
  ensure_floodgate_auth || true
  config_signature=$(sha256sum "$geyser_directory/config.yml" 2>/dev/null | awk '{print $1}' || true)
  echo "Starting ViaProxy + Geyser for Bedrock UDP port 19132."
  java -jar /app/ViaProxy.jar config viaproxy.yml &
  child_pid=$!

  while kill -0 "$child_pid" 2>/dev/null; do
    sleep 5
    # Geyser creates its default config during the first boot. Correct that
    # default and restart once so fresh installations also use Floodgate.
    if ensure_floodgate_auth; then
      kill -TERM "$child_pid" 2>/dev/null || true
      break
    fi
    if [ ! -s "$floodgate_key" ]; then
      echo "Floodgate key disappeared; restarting the adapter after server data settles."
      kill -TERM "$child_pid" 2>/dev/null || true
      break
    fi
    current_signature=$(sha256sum "$floodgate_key" | awk '{print $1}')
    if [ "$current_signature" != "$key_signature" ]; then
      echo "Floodgate key changed; restarting the adapter."
      kill -TERM "$child_pid" 2>/dev/null || true
      break
    fi
    current_config_signature=$(sha256sum "$geyser_directory/config.yml" 2>/dev/null | awk '{print $1}' || true)
    if [ "$current_config_signature" != "$config_signature" ]; then
      echo "Geyser settings changed; restarting the adapter."
      kill -TERM "$child_pid" 2>/dev/null || true
      break
    fi
  done

  wait "$child_pid" 2>/dev/null || true
  child_pid=
  sleep 2
done
