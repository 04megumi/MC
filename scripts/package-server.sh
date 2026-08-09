#!/usr/bin/env sh
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: $0 SERVER_DIRECTORY [OUTPUT_FILE]" >&2
  exit 1
fi

source_input=$1
if [ ! -d "$source_input" ]; then
  echo "Server directory does not exist: $source_input" >&2
  exit 1
fi

source_dir=$(CDPATH= cd -- "$source_input" && pwd)
if [ ! -f "$source_dir/server.properties" ] && [ ! -d "$source_dir/world" ]; then
  echo "The directory does not look like a Minecraft server: $source_dir" >&2
  exit 1
fi

if [ "$#" -eq 2 ]; then
  output_file=$2
else
  output_file="minecraft-server-$(date '+%Y%m%d-%H%M%S').mcpack"
fi

case "$output_file" in
  /*) ;;
  *) output_file="$(pwd)/$output_file" ;;
esac

echo "Packaging: $source_dir"
echo "Output:    $output_file"
echo "Make sure the old Minecraft process is stopped before continuing."

tar \
  --exclude='./logs' \
  --exclude='./crash-reports' \
  --exclude='./cache' \
  --exclude='./.cache' \
  --exclude='./.DS_Store' \
  --exclude='./.fabric/processedMods' \
  --exclude='./.fabric/remappedJars' \
  --exclude='*/session.lock' \
  -czf "$output_file" \
  -C "$source_dir" \
  .

echo "Portable package created successfully."
