#!/usr/bin/env bash
# One-shot setup for Ubuntu 24.04/26.04 or Debian 12+ (run as root).
# Usage: sudo bash deploy/install-vps.sh [/opt/discord-spotify-bot]
#
# Installs Node 22, ffmpeg, the Discord bot app, and the headless official
# Spotify Linux client stack (Xvfb + PulseAudio + MPRIS). go-librespot is not
# installed: Spotify retired the legacy AES audio-key path it depended on.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this script as root (sudo bash $0)" >&2
  exit 1
fi

APP_DIR="${1:-/opt/discord-spotify-bot}"
BOT_USER="bot"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "[1/6] Installing system packages (ffmpeg, curl, ca-certificates)..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ffmpeg curl ca-certificates tar

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/^v//' | cut -d. -f1)" -lt 22 ]; then
  echo "[2/6] Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
else
  echo "[2/6] Node.js $(node -v) already installed."
fi

echo "[3/6] Creating bot user and installing app to $APP_DIR..."
id -u "$BOT_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$BOT_USER"
mkdir -p "$APP_DIR" "$APP_DIR/data/spotify-desktop"
if [ "$SRC_DIR" != "$APP_DIR" ]; then
  cp -a "$SRC_DIR/." "$APP_DIR/"
fi
cd "$APP_DIR"

if [ ! -f .env ]; then
  cp .env.example .env
  echo "NOTE: .env was created from .env.example; fill it in before starting the service."
fi

if ! grep -q '^SPOTIFY_DESKTOP_DIR=' .env; then
  echo "SPOTIFY_DESKTOP_DIR=$APP_DIR/data/spotify-desktop" >> .env
fi
if ! grep -q '^PULSE_SERVER=' .env; then
  echo "PULSE_SERVER=unix:/run/spotify-headless/native" >> .env
fi

chown -R "$BOT_USER:$BOT_USER" "$APP_DIR"
chmod 600 "$APP_DIR/.env"
chmod 700 "$APP_DIR/data" "$APP_DIR/data/spotify-desktop"
chmod a+x "$APP_DIR/deploy/spotify-headless.sh" "$APP_DIR/deploy/install-spotify-headless.sh"

sudo -u "$BOT_USER" env HOME="/home/$BOT_USER" npm ci --omit=dev

echo "[4/6] Installing headless Spotify desktop stack..."
bash "$APP_DIR/deploy/install-spotify-headless.sh" "$APP_DIR"

echo "[5/6] Installing Discord bot systemd unit..."
NODE_BIN="$(command -v node)"
sed "s#/usr/bin/node#${NODE_BIN}#g; s#/opt/discord-spotify-bot#${APP_DIR}#g" \
  deploy/discord-spotify-bot.service > /etc/systemd/system/discord-spotify-bot.service

# If Node lives under /home (e.g. Homebrew), apply the optional ProtectHome override.
case "$NODE_BIN" in
  /home/*)
    mkdir -p /etc/systemd/system/discord-spotify-bot.service.d
    cp deploy/discord-spotify-bot.service.d/node-homebrew.conf.example \
      /etc/systemd/system/discord-spotify-bot.service.d/node-homebrew.conf
    echo "NOTE: Node is under /home; installed ProtectHome=read-only drop-in."
    ;;
esac

systemctl daemon-reload
systemctl enable discord-spotify-bot

echo "[6/6] Done."
cat <<EOF

Next steps:
  1. Edit $APP_DIR/.env: DISCORD_TOKEN, GUILD_ID, ALLOWED_USER_IDS and/or ALLOWED_ROLE_IDS.
  2. One-time Spotify sign-in via SSH tunnel + noVNC (viewers listen on 127.0.0.1 only):
       ssh -L 6080:127.0.0.1:6080 <user>@<host>
       Open http://localhost:6080/vnc.html → Connect → Log in / scan QR.
       Then disable the viewers:
         sudo systemctl disable --now spotify-signin-novnc.service spotify-signin-vnc.service
  3. Start the bot and watch logs:
       systemctl start discord-spotify-bot
       journalctl -u discord-spotify-bot -u spotify-headless -f
  4. In Discord, join a voice channel and run /join. In Spotify, pick the Connect speaker
     (device name is often the hostname, e.g. career-ops, not always SolSpotify).
EOF
