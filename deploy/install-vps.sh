#!/usr/bin/env bash
# One-shot setup for Ubuntu 24.04/26.04 or Debian 12+ (run as root).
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
GO_LIBRESPOT_VERSION="0.10.8"
GO_LIBRESPOT_SHA256_X86_64="e6998d8b8f37d759f649677f67559988e6a1bef858b7ed16a1efb9cb2e6c817e"
GO_LIBRESPOT_SHA256_ARM64="eb479598e2fc42654c10541621bb4762d20f3af751d9fe528836b63faa0a6444"

echo "[1/7] Installing system packages (ffmpeg, curl, ca-certificates)..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ffmpeg curl ca-certificates tar

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/^v//' | cut -d. -f1)" -lt 22 ]; then
  echo "[2/7] Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
else
  echo "[2/7] Node.js $(node -v) already installed."
fi

echo "[3/7] Installing go-librespot ${GO_LIBRESPOT_VERSION} with SHA-256 verification..."
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)
    GO_ARCH="x86_64"
    GO_SHA="$GO_LIBRESPOT_SHA256_X86_64"
    ;;
  aarch64|arm64)
    GO_ARCH="arm64"
    GO_SHA="$GO_LIBRESPOT_SHA256_ARM64"
    ;;
  *)
    echo "Unsupported architecture: $ARCH" >&2
    exit 1
    ;;
esac
TMP_TGZ="$(mktemp)"
curl -fsSL "https://github.com/devgianlu/go-librespot/releases/download/v${GO_LIBRESPOT_VERSION}/go-librespot_linux_${GO_ARCH}.tar.gz" -o "$TMP_TGZ"
echo "${GO_SHA}  ${TMP_TGZ}" | sha256sum -c -
tar -xzf "$TMP_TGZ" -C /usr/local/bin go-librespot
chmod a+rx /usr/local/bin/go-librespot
rm -f "$TMP_TGZ"
/usr/local/bin/go-librespot --help >/dev/null

echo "[4/7] Creating bot user and installing app to $APP_DIR..."
id -u "$BOT_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$BOT_USER"
mkdir -p "$APP_DIR" "$APP_DIR/data/go-librespot"
if [ "$SRC_DIR" != "$APP_DIR" ]; then
  cp -a "$SRC_DIR/." "$APP_DIR/"
fi
cd "$APP_DIR"

if [ ! -f .env ]; then
  cp .env.example .env
  echo "NOTE: .env was created from .env.example; fill it in before starting the service."
fi

if ! grep -q '^LIBRESPOT_CONFIG_DIR=' .env; then
  echo "LIBRESPOT_CONFIG_DIR=$APP_DIR/data/go-librespot" >> .env
fi
if ! grep -q '^LIBRESPOT_PATH=' .env; then
  echo "LIBRESPOT_PATH=/usr/local/bin/go-librespot" >> .env
fi

chown -R "$BOT_USER:$BOT_USER" "$APP_DIR"
chmod 600 "$APP_DIR/.env"
chmod 700 "$APP_DIR/data" "$APP_DIR/data/go-librespot"

sudo -u "$BOT_USER" env HOME="/home/$BOT_USER" npm ci --omit=dev

echo "[5/7] Installing systemd unit..."
NODE_BIN="$(command -v node)"
sed "s#/usr/bin/node#${NODE_BIN}#g; s#/opt/discord-spotify-bot#${APP_DIR}#g" \
  deploy/discord-spotify-bot.service > /etc/systemd/system/discord-spotify-bot.service
systemctl daemon-reload
systemctl enable discord-spotify-bot

echo "[6/7] Pair Spotify Connect (headless device authorization)..."
echo "Run this as the bot user after .env is filled in:"
echo "  sudo -u $BOT_USER env HOME=/home/$BOT_USER LIBRESPOT_CONFIG_DIR=$APP_DIR/data/go-librespot npm run auth"
echo "Then open the printed https://spotify.com/pair URL on your phone or computer."

echo "[7/7] Done."
cat <<EOF

Next steps:
  1. Edit $APP_DIR/.env: DISCORD_TOKEN, GUILD_ID, ALLOWED_USER_IDS and/or ALLOWED_ROLE_IDS.
  2. Pair Spotify Connect (no LAN Zeroconf, no Tailscale, no desktop browser on the VPS):
       sudo -u $BOT_USER env HOME=/home/$BOT_USER LIBRESPOT_CONFIG_DIR=$APP_DIR/data/go-librespot npm run auth --prefix $APP_DIR
     Open the printed pair URL, approve access, then Ctrl+C is not required; the script exits after pairing.
  3. Start and watch logs:
       systemctl start discord-spotify-bot
       journalctl -u discord-spotify-bot -f
  4. In Discord, join a voice channel and run /join. In Spotify, pick the SolSpotify speaker.
EOF
