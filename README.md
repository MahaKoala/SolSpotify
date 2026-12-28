# SolSpotify

A Discord music bot that plays **Spotify Connect** audio directly in a voice channel.

You select the VPS as a speaker in the Spotify app. The official Spotify Linux desktop client (running headless) receives the stream. The bot captures that audio from a PulseAudio null sink, resamples it for Discord, and plays it in voice. Play, pause, skip, and seek stay under Spotify's control.

## Why not go-librespot?

`main-mo` originally used [go-librespot](https://github.com/devgianlu/go-librespot) as a Connect speaker. Spotify has phased out the legacy AES audio-key path that librespot-style clients relied on ([go-librespot#279](https://github.com/devgianlu/go-librespot/issues/279)): every track fails with `failed retrieving aes key with code 1`.

This repo now uses the **official Spotify Linux client** headless:

| Piece | Role |
| --- | --- |
| Xvfb `:99` + openbox | Fake display for the desktop client |
| Session D-Bus | MPRIS control (`playerctl` / `dbus-send`) |
| PulseAudio null sink `solspotify_sink` | 48 kHz stereo s16le virtual output |
| `spotify --no-sandbox` | Official Connect speaker |
| `parec` on `solspotify_sink.monitor` | Captures PCM into the bot's existing ffmpeg pipeline |
| x11vnc + noVNC (127.0.0.1 only) | One-time sign-in via SSH tunnel |

## Commands

| Command | What it does |
| --- | --- |
| `/join` | Join your voice channel and start playing the Connect stream |
| `/leave` | Disconnect from voice |
| `/status` | Show Connect authentication, voice state, and the current track |
| `/volume <0-100>` | Set Discord playback volume |
| `/reconnect` | Restart PulseAudio capture and rejoin voice if you are in a channel |
| `/spotify pause\|resume\|next\|previous` | Control the Connect speaker from Discord (MPRIS) |
| `/help` | In-Discord quick reference |

Control commands are restricted. Set `ALLOWED_USER_IDS` and/or `ALLOWED_ROLE_IDS`. If both are empty, only members with **Manage Server** can control the bot.

## Requirements

- **Spotify Premium** on the account you sign in
- **Node.js 22.12+** (Node 22 is required by `@discordjs/voice` 0.19)
- **ffmpeg**, **parec** (PulseAudio), **playerctl**, and **dbus-send** on `PATH`
- Official **spotify-client** plus the headless stack (installer below)
- Ubuntu 24.04 or 26.04, or another modern Debian-family x86_64 host

## 1. Create the Discord bot

1. Go to <https://discord.com/developers/applications> -> **New Application**.
2. Open **Bot** -> **Reset Token** and copy the token (this is `DISCORD_TOKEN`). No privileged intents are needed.
3. Open **General Information** and copy the **Application ID**.
4. Invite the bot with this URL (replace `YOUR_APP_ID`):

   ```
   https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&permissions=3165184&scope=bot%20applications.commands
   ```

   (View Channels, Send Messages, Embed Links, Connect, Speak.)
5. Optional but recommended: enable Developer Mode, copy your Server ID, and put it in `GUILD_ID`.

## 2. Configure

```bash
cp .env.example .env
# edit .env: DISCORD_TOKEN, GUILD_ID, ALLOWED_USER_IDS
npm install
```

Spotify Web API client ID/secret are optional. Playback does not use them. Never put Spotify account passwords or tokens for the desktop client into `.env`.

## 3. One-time Spotify sign-in (noVNC over SSH)

After the headless stack is running (`spotify-headless.service` plus the sign-in units), authenticate once from your PC. The VNC/noVNC listeners are bound to **127.0.0.1 only**.

1. Open an SSH tunnel and leave the window open:

   ```bash
   ssh -L 6080:127.0.0.1:6080 <user>@<host>
   ```

   Add `-i` with your SSH key if it is not the default.

2. Open <http://localhost:6080/vnc.html> in your browser and click **Connect** (no password).

3. Scan the QR code on the Spotify screen with your phone, or click **Log in** (Epiphany is the default browser for the bot user so the login window works).

4. Once Spotify is signed in, close the SSH tunnel and disable the viewers:

   ```bash
   sudo systemctl disable --now spotify-signin-novnc.service spotify-signin-vnc.service
   ```

5. In Discord run `/join`, then pick the speaker in Spotify Connect. It may show the VPS hostname instead of `SolSpotify`.

`npm run auth` prints these steps; it does not start go-librespot.

## 4. Test locally

Local desktop playback still needs PulseAudio + a running Spotify client (or the full headless stack). On a laptop you can point `PULSE_MONITOR_SOURCE` at a real monitor source for experiments; production is the VPS path below.

```bash
npm start
```

You should see `[bot] Logged in as ...`. In Discord, join a voice channel, run `/join`, then in Spotify choose the Connect speaker and press play.

## 5. Deploy / rebuild a fresh VPS (Ubuntu 24.04 / 26.04)

A 1 vCPU / 1–2 GB instance is enough. From a git checkout of this repo:

```bash
sudo bash deploy/install-vps.sh /opt/discord-spotify-bot
```

That installer:

1. Installs ffmpeg and Node 22 if needed
2. Creates the `bot` system user and installs the app under `/opt/discord-spotify-bot`
3. Runs `deploy/install-spotify-headless.sh` to add the Spotify apt repo (signing key `5384CE82BA52C83A`), install `spotify-client` + Xvfb/Pulse/D-Bus/openbox/x11vnc/noVNC/Epiphany/playerctl, set Epiphany as the default browser, and enable systemd units
4. Installs `discord-spotify-bot.service` with `After=`/`Wants=` on `spotify-headless` and Pulse/desktop env vars

Headless-only (if the Node app is already deployed):

```bash
sudo bash deploy/install-spotify-headless.sh /opt/discord-spotify-bot
```

Then fill `.env` and sign in via the noVNC flow above. Start the bot:

```bash
sudo systemctl start discord-spotify-bot
journalctl -u discord-spotify-bot -u spotify-headless -f
```

If Node lives under `/home` (for example Homebrew), the VPS installer automatically applies the optional `ProtectHome=read-only` drop-in from `deploy/discord-spotify-bot.service.d/node-homebrew.conf.example`.

### Updating

```bash
cd /opt/discord-spotify-bot
sudo -u bot git pull
sudo -u bot npm ci --omit=dev
sudo systemctl restart spotify-headless discord-spotify-bot
```

## Discord voice connection

The VPS previously looped `signalling -> connecting -> signalling` and never reached `ready`. That matches Discord now requiring DAVE (voice E2EE). `@discordjs/voice` 0.18 with `tweetnacl` cannot complete that handshake; Discord closes the voice websocket after Hello (close code 4017).

This bot uses:

- `@discordjs/voice` 0.19.2, which speaks voice gateway v8 and DAVE
- `@snazzah/davey` (installed with `@discordjs/voice`) for DAVE
- native Node `aes-256-gcm` when Discord selects `aead_aes256_gcm_rtpsize`
- `libsodium-wrappers` as the XChaCha20-Poly1305 fallback
- `opusscript` for Opus encode
- `/join` waits until the voice connection is actually `ready`

## Audio path

1. Spotify app → Spotify Connect → official Linux client on the VPS
2. Client plays into PulseAudio sink `solspotify_sink` (48 kHz stereo s16le)
3. `parec` captures `solspotify_sink.monitor`, resampled to 44.1 kHz stereo s16le for the existing pipeline
4. ffmpeg resamples to 48 kHz stereo PCM for Discord
5. Silence frames while Spotify is paused or idle, so Discord voice stays healthy
6. `@discordjs/voice` plays the raw 48 kHz stream

`/spotify pause|resume|next|previous` and `/status` talk to the client over MPRIS on the session D-Bus published by `spotify-headless.service`.

## Configuration reference (`.env`)

| Variable | Default | Notes |
| --- | --- | --- |
| `DISCORD_TOKEN` | - | Bot token (required) |
| `GUILD_ID` | - | Register slash commands in one server instantly |
| `ALLOWED_USER_IDS` | - | Comma-separated user IDs allowed to control the bot |
| `ALLOWED_ROLE_IDS` | - | Comma-separated role IDs allowed to control the bot |
| `SPOTIFY_DEVICE_NAME` | `SolSpotify` | Preferred Connect display name (OS hostname may win) |
| `SPOTIFY_DESKTOP_DIR` | `./data/spotify-desktop` | XDG dirs + dbus-address for the desktop client |
| `PULSE_SERVER` | `unix:/run/spotify-headless/native` | Pulse socket from `spotify-headless` |
| `PULSE_MONITOR_SOURCE` | `solspotify_sink.monitor` | Capture source for `parec` |
| `VOLUME` | `0.8` | Discord playback volume, 0 to 1 |
| `FFMPEG_PATH` | `ffmpeg` | Override if not on `PATH` |
| `DEBUG_VOICE` | - | Set to `1` for voice gateway debug logs |
| `LIBRESPOT_*` / `SPOTIFY_BITRATE` | - | Legacy; unused for playback |

## Troubleshooting

- **Voice loops signalling/connecting**: confirm `npm ls @discordjs/voice @snazzah/davey` and that startup logs include a DAVE library version. Node must be 22.12+.
- **`/join` says you are not allowed**: set `ALLOWED_USER_IDS` to your Discord user ID, or use an account with Manage Server if the allowlists are empty.
- **Speaker missing / not signed in**: finish the noVNC sign-in flow; confirm `/status` says authenticated and `playerctl -p spotify status` works with the headless D-Bus address.
- **Bot joins but no sound**: select the Connect speaker in Spotify and press play. Check `journalctl -u spotify-headless` and parec lines from the bot.
- **Spotify apt key errors**: use the current signing key `5384CE82BA52C83A` (older documented keys expire).
- **Slash commands not showing up**: set `GUILD_ID` and restart.

## Limitations

- Spotify Premium is required by Spotify Connect.
- One signed-in Spotify account drives the speaker.
- Intended for personal or friend-server use.
- Sign-in is a one-time desktop/QR flow; keep VNC/noVNC disabled afterward.

## Session notes

Earlier deployment notes (no secrets or host addresses) live in `docs/SESSION_NOTES_2026-12-22.md`.
