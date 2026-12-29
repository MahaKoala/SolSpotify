#!/usr/bin/env bash
# Idempotent install of the headless official Spotify Linux client stack.
# Target: Ubuntu 24.04 / 26.04 (or similar Debian-family x86_64).
#
# Usage (as root):
#   sudo bash deploy/install-spotify-headless.sh [/opt/discord-spotify-bot]
#
# Installs: spotify-client, Xvfb, PulseAudio, D-Bus, openbox, x11vnc, noVNC,
# websockify, Epiphany, playerctl, and systemd units. VNC/noVNC stay on
# 127.0.0.1 only. After one-time sign-in, disable the viewer services.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this script as root (sudo bash $0)" >&2
  exit 1
fi

APP_DIR="${1:-/opt/discord-spotify-bot}"
BOT_USER="${BOT_USER:-bot}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SPOTIFY_DESKTOP_DIR="${SPOTIFY_DESKTOP_DIR:-$APP_DIR/data/spotify-desktop}"
# Current Spotify apt signing key (the older documented key is expired).
SPOTIFY_APT_KEY_FINGERPRINT="${SPOTIFY_APT_KEY_FINGERPRINT:-5384CE82BA52C83A}"

echo "[spotify-headless] Using APP_DIR=$APP_DIR BOT_USER=$BOT_USER"

echo "[1/6] Installing packages..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y \
  ca-certificates curl gnupg \
  xvfb x11-utils x11vnc \
  pulseaudio pulseaudio-utils \
  dbus-x11 \
  openbox \
  novnc websockify \
  epiphany-browser \
  playerctl \
  dbus

install -d -m 0755 /etc/apt/keyrings
KEYRING=/etc/apt/keyrings/spotify.gpg
if [ ! -f "$KEYRING" ]; then
  echo "[2/6] Adding Spotify apt repository (key $SPOTIFY_APT_KEY_FINGERPRINT)..."
  curl -fsSL "https://download.spotify.com/debian/pubkey_${SPOTIFY_APT_KEY_FINGERPRINT}.gpg" \
    | gpg --dearmor -o "$KEYRING"
  chmod a+r "$KEYRING"
else
  echo "[2/6] Spotify apt keyring already present."
fi

echo "deb [signed-by=$KEYRING] https://repository.spotify.com stable non-free" \
  > /etc/apt/sources.list.d/spotify.list
apt-get update -y
apt-get install -y spotify-client

id -u "$BOT_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$BOT_USER"

echo "[3/6] Preparing Spotify desktop data dir..."
mkdir -p "$SPOTIFY_DESKTOP_DIR"/{home,config,cache,data}
chown -R "$BOT_USER:$BOT_USER" "$SPOTIFY_DESKTOP_DIR"
chmod 700 "$SPOTIFY_DESKTOP_DIR" "$SPOTIFY_DESKTOP_DIR/home"

# Epiphany as default browser so Spotify's "Log in" button can open a window.
echo "[4/6] Setting Epiphany as default browser for $BOT_USER..."
BOT_HOME_DIR="$(getent passwd "$BOT_USER" | cut -d: -f6)"
mkdir -p "$BOT_HOME_DIR/.config" "$SPOTIFY_DESKTOP_DIR/home/.config"
chown -R "$BOT_USER:$BOT_USER" "$BOT_HOME_DIR" 2>/dev/null || true
sudo -u "$BOT_USER" env HOME="$SPOTIFY_DESKTOP_DIR/home" \
  xdg-settings set default-web-browser org.gnome.Epiphany.desktop 2>/dev/null \
  || true
sudo -u "$BOT_USER" env HOME="$BOT_HOME_DIR" \
  xdg-settings set default-web-browser org.gnome.Epiphany.desktop 2>/dev/null \
  || true

echo "[5/6] Installing systemd units..."
chmod a+x "$SCRIPT_DIR/spotify-headless.sh"

render_unit() {
  local src="$1"
  local dest="$2"
  sed "s#/opt/discord-spotify-bot#${APP_DIR}#g" "$src" > "$dest"
}

render_unit "$SCRIPT_DIR/spotify-headless.service" /etc/systemd/system/spotify-headless.service
render_unit "$SCRIPT_DIR/spotify-signin-vnc.service" /etc/systemd/system/spotify-signin-vnc.service
render_unit "$SCRIPT_DIR/spotify-signin-novnc.service" /etc/systemd/system/spotify-signin-novnc.service

# Bot unit drop-in for Pulse/D-Bus coupling (safe even if bot unit not installed yet).
mkdir -p /etc/systemd/system/discord-spotify-bot.service.d
cat > /etc/systemd/system/discord-spotify-bot.service.d/spotify-desktop.conf <<EOF
[Unit]
After=spotify-headless.service
Wants=spotify-headless.service

[Service]
Environment=PULSE_SERVER=unix:/run/spotify-headless/native
Environment=SPOTIFY_DESKTOP_DIR=${SPOTIFY_DESKTOP_DIR}
EOF

systemctl daemon-reload
systemctl enable spotify-headless.service
# Sign-in viewers: enable so first boot can authenticate; disable after sign-in.
systemctl enable spotify-signin-vnc.service spotify-signin-novnc.service
systemctl restart spotify-headless.service || systemctl start spotify-headless.service
systemctl restart spotify-signin-vnc.service spotify-signin-novnc.service \
  || systemctl start spotify-signin-vnc.service spotify-signin-novnc.service

echo "[6/6] Done."
cat <<EOF

Headless Spotify stack is installed.

One-time sign-in (localhost only; use an SSH tunnel from your PC):
  1. ssh -L 6080:127.0.0.1:6080 <user>@<host>
  2. Open http://localhost:6080/vnc.html and click Connect (no password).
  3. Scan the QR code, or click Log in (Epiphany opens for browser auth).
  4. After Spotify is signed in, close the tunnel and disable the viewers:

       sudo systemctl disable --now spotify-signin-novnc.service spotify-signin-vnc.service

  5. In Discord run /join, then pick the speaker in Spotify Connect
     (it may show as the hostname instead of SolSpotify).

Useful commands:
  systemctl status spotify-headless
  journalctl -u spotify-headless -f
  sudo -u $BOT_USER env PULSE_SERVER=unix:/run/spotify-headless/native \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/spotify-headless/bus playerctl -p spotify status

Optional: if Node lives under /home (Homebrew), install the example drop-in:
  $SCRIPT_DIR/discord-spotify-bot.service.d/node-homebrew.conf.example
EOF
