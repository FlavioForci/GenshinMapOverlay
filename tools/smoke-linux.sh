#!/usr/bin/env bash
# Launch both Linux delivery formats under Xvfb with separate, disposable profiles.
set -euo pipefail

appimages=(dist/*.AppImage)
debs=(dist/*.deb)
if [[ ${#appimages[@]} != 1 || ${#debs[@]} != 1 || ! -x ${appimages[0]} || ! -f ${debs[0]} ]]; then
  echo 'Expected one AppImage and one .deb in dist. Run npm run dist:linux first.' >&2
  exit 1
fi

work=$(mktemp -d)
cleanup() {
  pkill -KILL -f -- "--user-data-dir=$work/" || true
  rm -rf -- "$work"
}
trap cleanup EXIT

dpkg-deb --extract "${debs[0]}" "$work/deb"
deb_app="$work/deb/opt/Genshin Map Overlay/genshin-map-overlay"
desktop="$work/deb/usr/share/applications/genshin-map-overlay.desktop"
test -r "$desktop"
grep -Fq 'Exec="/opt/Genshin Map Overlay/genshin-map-overlay"' "$desktop"

launch() {
  local mode=$1 app=$2
  shift 2
  local profile="$work/$mode/config"
  local log="$profile/overlay.log"
  local match="--user-data-dir=$profile"
  local output="$work/$mode/stdout.log"
  mkdir -p "$profile"

  env XDG_CONFIG_HOME="$profile" "$@" "$app" "$match" --no-sandbox --enable-logging=stderr >"$output" 2>&1 &
  local launcher=$!

  local ready=false
  for ((attempt = 0; attempt < 30; attempt++)); do
    if grep -Fq 'overlay: renderer loaded' "$log" 2>/dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  sleep 2
  echo "::group::$mode"
  if [[ $ready != true ]]; then cat "$output"; fi
  if [[ -f $log ]]; then cat "$log"; fi
  echo '::endgroup::'

  if [[ $ready != true ]]; then
    echo "$mode: the overlay renderer did not load" >&2
    exit 1
  fi
  pgrep -f -- "$match" >/dev/null
  if grep -E 'Uncaught |FATAL:|Unable to load preload script|JavaScript error occurred' "$output" >/dev/null; then
    echo "$mode: Electron reported a startup error" >&2
    exit 1
  fi
  if [[ $mode == wayland ]]; then
    grep -Fq 'natives Wayland false' "$log"
  fi
  pkill -KILL -f -- "$match" || true
  wait "$launcher" 2>/dev/null || true
}

launch appimage "$PWD/${appimages[0]}" XDG_SESSION_TYPE=x11 APPIMAGE_EXTRACT_AND_RUN=1
launch deb "$deb_app" XDG_SESSION_TYPE=x11
# Simulate a Wayland session with DISPLAY available. The process must restart with X11.
launch wayland "$PWD/dist/linux-unpacked/genshin-map-overlay" XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-test
