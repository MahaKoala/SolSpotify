#!/usr/bin/env bash
# Headless official Spotify desktop client for SolSpotify.
# Started by spotify-headless.service as the bot user.
set -u

APP_DIR="${APP_DIR:-/opt/discord-spotify-bot}"
BASE="${SPOTIFY_DESKTOP_DIR:-$APP_DIR/data/spotify-desktop}"
export HOME="$BASE/home"
export XDG_CONFIG_HOME="$BASE/config"
export XDG_CACHE_HOME="$BASE/cache"
export XDG_DATA_HOME="$BASE/data"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/spotify-headless}"
export DISPLAY="${DISPLAY:-:99}"
export PULSE_SERVER="${PULSE_SERVER:-unix:$XDG_RUNTIME_DIR/native}"

mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME"
chmod 700 "$BASE" "$HOME" 2>/dev/null || true

pids=()
cleanup() {
  trap - EXIT TERM INT
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done
  sleep 1
  for p in "${pids[@]}"; do kill -9 "$p" 2>/dev/null; done
  pulseaudio --kill 2>/dev/null || true
}
trap cleanup EXIT TERM INT

DISPLAY_NUM="${DISPLAY#:}"
rm -f "/tmp/.X${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X${DISPLAY_NUM}"
Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp -ac &
pids+=($!)
for _ in $(seq 1 50); do xdpyinfo -display "$DISPLAY" >/dev/null 2>&1 && break; sleep 0.2; done
echo "[headless] Xvfb $DISPLAY ready"

# Session D-Bus; address file is read by the Discord bot for MPRIS control.
rm -f "$BASE/dbus-address"
dbus-daemon --session --nofork --address="unix:path=$XDG_RUNTIME_DIR/bus" &
pids+=($!)
for _ in $(seq 1 50); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 0.2; done
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
printf '%s\n' "$DBUS_SESSION_BUS_ADDRESS" > "$BASE/dbus-address"
chmod 600 "$BASE/dbus-address"
echo "[headless] session D-Bus ready at $DBUS_SESSION_BUS_ADDRESS"

# PulseAudio with a dedicated null sink (48 kHz stereo s16le).
# The Discord bot captures solspotify_sink.monitor via parec (resampled to 44.1 kHz).
pulseaudio --kill 2>/dev/null || true
pulseaudio --daemonize=no --exit-idle-time=-1 --log-target=stderr \
  -n \
  --load="module-native-protocol-unix socket=$XDG_RUNTIME_DIR/native auth-anonymous=1" \
  --load="module-null-sink sink_name=solspotify_sink rate=48000 channels=2 format=s16le sink_properties=device.description=SolSpotify" \
  --load="module-always-sink" &
pids+=($!)
for _ in $(seq 1 50); do pactl info >/dev/null 2>&1 && break; sleep 0.2; done
pactl set-default-sink solspotify_sink
echo "[headless] PulseAudio ready, default sink: $(pactl get-default-sink)"

openbox &
pids+=($!)

# shellcheck disable=SC2086
spotify --no-sandbox --disable-gpu ${SPOTIFY_EXTRA_ARGS:-} &
SPOTIFY_PID=$!
pids+=($SPOTIFY_PID)
echo "[headless] spotify started pid $SPOTIFY_PID"

wait -n "${pids[@]}"
echo "[headless] a child process exited; shutting down"
exit 1
