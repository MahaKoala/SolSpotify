# SolSpotify

A Discord music bot that plays **Spotify Connect** audio directly in a voice channel.

You select the VPS bot as a speaker in the Spotify app (for example `SolSpotify`). Spotify streams the exact track to the server through `go-librespot`. The bot resamples that PCM to Discord's 48 kHz stereo format and plays it in voice. Play, pause, skip, and seek stay under Spotify's control, so Discord stays in sync with the real Spotify stream.

This replaces the old YouTube / `yt-dlp` matching pipeline. There is no YouTube datacenter IP block to work around, and Tailscale is not required.

## Commands

| Command | What it does |
| --- | --- |
| `/join` | Join your voice channel and start playing the Connect stream |
| `/leave` | Disconnect from voice |
| `/status` | Show Connect authentication, voice state, and the current track |
| `/volume <0-100>` | Set Discord playback volume |
| `/reconnect` | Restart `go-librespot` and rejoin voice if you are in a channel |
| `/spotify pause\|resume\|next\|previous` | Control the Connect speaker from Discord |
| `/help` | In-Discord quick reference |

Control commands are restricted. Set `ALLOWED_USER_IDS` and/or `ALLOWED_ROLE_IDS`. If both are empty, only members with **Manage Server** can control the bot.

## Requirements

- **Spotify Premium** on the account you pair
- **Node.js 22.12+** (Node 22 is required by `@discordjs/voice` 0.19)
- **ffmpeg** on `PATH`
- **go-librespot** on `PATH` (the VPS installer downloads a checksum-verified release binary)
- Ubuntu 24.04 or 26.04, or another modern Debian-family x86_64 host

## Why go-librespot

`go-librespot` is the better fit for a headless VPS:

- Official GitHub release binaries for Linux x86_64, with published SHA-256 digests
- **Device authorization** (`spotify.com/pair`) so you can authenticate without a browser on the VPS and without LAN Zeroconf / mDNS discovery
- Credentials cached in the config directory after the first pair
- Pipe backend writes raw `s16le` PCM to stdout
- Local HTTP API for status, pairing codes, and playback commands

Classic `librespot` can also pipe audio, but its latest GitHub release does not ship the same ready-to-verify Linux binaries, and headless OAuth is a copy-the-redirect-URL flow rather than a pair code.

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

Spotify Web API client ID/secret are optional. Playback does not use them.

## 3. Pair Spotify Connect on a headless VPS

The bot uses go-librespot **device authorization**. The VPS prints a short code; you approve it from any phone or computer.

```bash
npm run auth
```

The script prints a URL like `https://spotify.com/pair?code=XXXXXX`. Open it, approve access, and wait until the script reports that pairing succeeded. Credentials are stored under `LIBRESPOT_CONFIG_DIR` (default `./data/go-librespot`) and reused on later starts.

If the bot starts before pairing, `/status` and the service logs show the same pair URL and code.

LAN discovery is not used (`zeroconf_enabled: false`). After pairing, the speaker appears in Spotify Connect over Spotify's servers, so your phone does not need to be on the VPS network.

## 4. Test locally

```bash
npm start
```

You should see `[bot] Logged in as ...`. In Discord, join a voice channel, run `/join`, then in Spotify choose **SolSpotify** and press play.

## 5. Deploy to a VPS (Ubuntu 24.04 / 26.04)

A 1 vCPU / 1 GB instance is enough. The installer installs ffmpeg, Node 22, and a checksum-verified go-librespot binary, creates a `bot` user, and enables systemd.

```bash
sudo bash deploy/install-vps.sh /opt/discord-spotify-bot
```

Then pair and start:

```bash
sudo nano /opt/discord-spotify-bot/.env
sudo -u bot env HOME=/home/bot LIBRESPOT_CONFIG_DIR=/opt/discord-spotify-bot/data/go-librespot \
  npm run auth --prefix /opt/discord-spotify-bot
sudo systemctl start discord-spotify-bot
journalctl -u discord-spotify-bot -f
```

`yt-dlp`, Cloudflare WARP, and Tailscale are not part of this deploy.

### Updating

```bash
cd /opt/discord-spotify-bot
sudo -u bot git pull
sudo -u bot npm ci --omit=dev
sudo systemctl restart discord-spotify-bot
```

If you bump go-librespot, update the version and SHA-256 pins in `deploy/install-vps.sh` and re-run the installer.

## Discord voice connection

The VPS previously looped `signalling -> connecting -> signalling` and never reached `ready`. That matches Discord now requiring DAVE (voice E2EE). `@discordjs/voice` 0.18 with `tweetnacl` cannot complete that handshake; Discord closes the voice websocket after Hello (close code 4017).

This bot now uses:

- `@discordjs/voice` 0.19.2, which speaks voice gateway v8 and DAVE
- `@snazzah/davey` (installed with `@discordjs/voice`) for DAVE
- native Node `aes-256-gcm` when Discord selects `aead_aes256_gcm_rtpsize`
- `libsodium-wrappers` as the XChaCha20-Poly1305 fallback
- `opusscript` for Opus encode
- `/join` waits until the voice connection is actually `ready`

`tweetnacl` is no longer a dependency. Discord deprecated the encryption modes it provided.

## Audio path

1. Spotify app -> Spotify Connect -> `go-librespot` (`bitrate: 320`, FLAC preferred when available)
2. Raw PCM `s16le` 44.1 kHz stereo on stdout
3. ffmpeg resample to 48 kHz stereo PCM
4. Silence frames while Spotify is paused or idle, so Discord voice stays healthy without spinning on a blocked pipe
5. `@discordjs/voice` plays the raw 48 kHz stream

If `go-librespot` or ffmpeg exits, the bot restarts the process and reattaches the pipeline. `/leave`, `/reconnect`, and shutdown tear the child processes down.

## Configuration reference (`.env`)

| Variable | Default | Notes |
| --- | --- | --- |
| `DISCORD_TOKEN` | - | Bot token (required) |
| `GUILD_ID` | - | Register slash commands in one server instantly |
| `ALLOWED_USER_IDS` | - | Comma-separated user IDs allowed to control the bot |
| `ALLOWED_ROLE_IDS` | - | Comma-separated role IDs allowed to control the bot |
| `SPOTIFY_DEVICE_NAME` | `SolSpotify` | Name shown in the Spotify Connect picker |
| `SPOTIFY_BITRATE` | `320` | 96, 160, or 320 |
| `LIBRESPOT_PATH` | `go-librespot` | Path to the go-librespot binary |
| `LIBRESPOT_CONFIG_DIR` | `./data/go-librespot` | Config + cached credentials |
| `LIBRESPOT_API_PORT` | `3678` | Local-only go-librespot API port |
| `VOLUME` | `0.8` | Discord playback volume, 0 to 1 |
| `FFMPEG_PATH` | `ffmpeg` | Override if not on `PATH` |
| `DEBUG_VOICE` | - | Set to `1` for voice gateway debug logs |

## Troubleshooting

- **Voice loops signalling/connecting**: confirm `npm ls @discordjs/voice @snazzah/davey` and that startup logs include a DAVE library version. Node must be 22.12+.
- **`/join` says you are not allowed**: set `ALLOWED_USER_IDS` to your Discord user ID, or use an account with Manage Server if the allowlists are empty.
- **Speaker missing in Spotify**: finish `npm run auth`, confirm `/status` says authenticated, then reopen the Connect picker.
- **Bot joins but no sound**: select `SolSpotify` in Spotify and press play. Check `journalctl` for go-librespot or ffmpeg errors.
- **Pairing code expired**: run `npm run auth` again, or restart the service and use the new code from `/status`.
- **Slash commands not showing up**: set `GUILD_ID` and restart.

## Limitations

- Spotify Premium is required by Spotify Connect.
- One paired Spotify account drives the speaker.
- Intended for personal or friend-server use.
- Podcasts and Connect playback work through go-librespot; local Spotify files are not a goal of this bot.
