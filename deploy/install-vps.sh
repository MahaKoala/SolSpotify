#!/usr/bin/env bash
# One-shot setup for Ubuntu 22.04/24.04 or Debian 12 (run as root).
# Usage: sudo bash deploy/install-vps.sh [/opt/discord-spotify-bot]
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
apt-get install -y ffmpeg curl ca-certificates

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/^v//' | cut -d. -f1)" -lt 20 ]; then
  echo "[2/6] Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
else
  echo "[2/6] Node.js $(node -v) already installed."
fi

echo "[3/6] Installing latest official yt-dlp binary..."
curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
chmod a+rx /usr/local/bin/yt-dlp

echo "[4/6] Creating bot user and installing app to $APP_DIR..."
id -u "$BOT_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$BOT_USER"
mkdir -p "$APP_DIR"
if [ "$SRC_DIR" != "$APP_DIR" ]; then
  cp -a "$SRC_DIR/." "$APP_DIR/"
fi
cd "$APP_DIR"

if [ ! -f .env ]; then
  cp .env.example .env
  echo "NOTE: .env was created from .env.example; fill it in before starting the service."
fi

chown -R "$BOT_USER:$BOT_USER" "$APP_DIR"
chmod 600 "$APP_DIR/.env"

sudo -u "$BOT_USER" env HOME="/home/$BOT_USER" npm ci --omit=dev

echo "[5/6] Installing systemd unit..."
sed "s#/usr/bin/node#$(command -v node)#g; s#/opt/discord-spotify-bot#$APP_DIR#g" \
  deploy/discord-spotify-bot.service > /etc/systemd/system/discord-spotify-bot.service
systemctl daemon-reload
systemctl enable discord-spotify-bot

echo "[6/6] Done."
cat <<EOF

Next steps:
  1. Edit $APP_DIR/.env: DISCORD_TOKEN, GUILD_ID, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_REFRESH_TOKEN
     The bot authenticates with normal user scopes, so run 'npm run auth' on a PC with a browser (or via
     'ssh -L 8888:127.0.0.1:8888 user@this-vps' then 'npm run auth' on the VPS) and put SPOTIFY_REFRESH_TOKEN in .env.
  2. Start and watch logs:
       systemctl start discord-spotify-bot
       journalctl -u discord-spotify-bot -f
  3. Update yt-dlp when YouTube changes: sudo yt-dlp -U && sudo systemctl restart discord-spotify-bot
EOF
