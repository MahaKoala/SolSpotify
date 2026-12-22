# Discord + Spotify Music Bot

A Discord voice music bot that is **driven by your Spotify account**. Play, pause, or skip on any Spotify device (phone, desktop, web) and the bot mirrors it in your Discord voice channel within a few seconds. You can also control your Spotify playback from Discord.

Spotify is the remote control and track list. The actual audio is matched and streamed from YouTube (via `yt-dlp` + `ffmpeg`) because Spotify does not allow bots to stream its audio.

## Commands

| Command | What it does |
| --- | --- |
| `/sync on` / `/sync off` | Mirror your Spotify playback into the voice channel you are in (the main feature) |
| `/join` / `/leave` | Connect / disconnect (`/leave` also turns sync off) |
| `/play <query>` | Play from YouTube: search text, YouTube URL, or Spotify track link |
| `/pause` `/resume` `/skip` `/stop` `/queue` | Control Discord playback |
| `/spotify status` | Show what is playing on Spotify |
| `/spotify pause` `/resume` `/next` `/previous` | Control Spotify itself |
| `/spotify play <query>` | Search Spotify and play a track |
| `/spotify volume <0-100>` | Set the Spotify device volume |
| `/help` | In-Discord quick reference |

### How sync behaves

- Spotify starts playing a track -> bot matches `artist - title` on YouTube and plays it in the voice channel.
- Spotify pauses / resumes -> bot pauses / resumes.
- Spotify skips or the next track starts -> bot switches to the new track.
- Enabling `/sync on` while a song is already playing starts from the beginning of that song (not from Spotify's current position).
- `/play` still works independently; the next Spotify track change replaces whatever `/play` queued.
- Playback is checked every `SPOTIFY_POLL_MS` (default 5 seconds).

## Requirements

- **Spotify Premium** on the account you authorize (required by Spotify for playback control and playback state).
- **Node.js 20+**
- **ffmpeg** on `PATH`
- **yt-dlp** on `PATH` (use the latest official binary; see Troubleshooting)

## 1. Create the Discord bot

1. Go to <https://discord.com/developers/applications> -> **New Application**.
2. Open **Bot** -> **Reset Token** and copy the token (this is `DISCORD_TOKEN`). No privileged intents are needed.
3. Open **General Information** and copy the **Application ID**.
4. Invite the bot with this URL (replace `YOUR_APP_ID`):

   ```
   https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&permissions=3165184&scope=bot%20applications.commands
   ```

   (View Channels, Send Messages, Embed Links, Connect, Speak.)
5. Optional but recommended: in Discord enable **Settings -> Advanced -> Developer Mode**, then right-click your server icon -> **Copy Server ID**. Put it in `GUILD_ID` so slash commands register instantly in that server.

## 2. Create the Spotify app

1. Go to <https://developer.spotify.com/dashboard> -> **Create app**.
2. Any name/description; set the **Redirect URI** to exactly:

   ```
   http://127.0.0.1:8888/callback
   ```

3. Save, then open the app's **Settings** and copy the **Client ID** and **Client secret**.

## 3. Configure and authorize

```bash
cp .env.example .env
# edit .env: DISCORD_TOKEN, GUILD_ID, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET
npm install
npm run auth
```

`npm run auth` prints a Spotify URL. Open it in a browser, log in, approve access; Spotify redirects to `http://127.0.0.1:8888/callback`, which the script is listening on, and the script writes `SPOTIFY_REFRESH_TOKEN` into `.env` automatically.

The script requests `user-read-currently-playing` and `user-modify-playback-state` (the scope set Spotify's current Personal-tier guide for playback control uses).

> Run `npm run auth` on your PC (the one with a browser), then copy the resulting `.env` to the server. On the VPS your browser's `127.0.0.1` is not the server's; if you must run it there, tunnel first with `ssh -L 8888:127.0.0.1:8888 user@your-vps` and then run it.

## 4. Test locally

```bash
npm start
```

You should see `[bot] Logged in as ...` and `[commands] Registered ...`. In Discord, join a voice channel, run `/sync on`, and play something in Spotify.

## 5. Deploy to a VPS (Ubuntu/Debian)

The bot must run on an always-on machine, so a VPS works well. A 1 vCPU / 1 GB instance is plenty.

Copy the project to the VPS and run the installer script (installs ffmpeg, Node 22, yt-dlp, creates a `bot` user, installs dependencies, and enables the systemd service):

```bash
sudo bash deploy/install-vps.sh /opt/discord-spotify-bot
```

Manual equivalent (if you prefer to do each step yourself):

```bash
# 1. System packages: ffmpeg, Node.js 22 LTS, yt-dlp official binary
sudo apt update && sudo apt install -y ffmpeg curl
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp
```

Copy the project from your PC (run on the PC, adjust user/host):

```bash
scp -r discord-spotify-bot user@your-vps:/tmp/discord-spotify-bot
```

On the VPS:

```bash
sudo useradd --system --create-home --shell /usr/sbin/nologin bot
sudo mv /tmp/discord-spotify-bot /opt/discord-spotify-bot
sudo chown -R bot:bot /opt/discord-spotify-bot
sudo chmod 600 /opt/discord-spotify-bot/.env
cd /opt/discord-spotify-bot
sudo -u bot npm ci --omit=dev

sudo cp deploy/discord-spotify-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now discord-spotify-bot
journalctl -u discord-spotify-bot -f
```

If `which node` is not `/usr/bin/node`, update `ExecStart` in the service file. By default the bot passes `--js-runtimes node` to yt-dlp (Node is already installed on the machine); this is what makes YouTube work reliably with recent yt-dlp releases.

### Updating

YouTube changes periodically; when playback suddenly stops working:

```bash
sudo yt-dlp -U
sudo systemctl restart discord-spotify-bot
```

## Diva bridge (optional playback backend)

If direct YouTube streaming is blocked from your server (datacenter IP bot-gating), the bot can
use the **Diva** music bot (`divabot.xyz`) as its playback engine instead. In this mode the VPS bot
stays the Spotify watcher/controller and forwards every action to Diva through Diva's own
web-player gateway:

- `/sync on` / `/join` -> asks Diva to join your voice channel
- Spotify track change -> Diva `play_now` with the Spotify track link (`https://open.spotify.com/track/<id>`)
- Spotify pause / resume -> Diva `pause` / `play`
- `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/queue` are forwarded to Diva (source shown as "Diva")

Setup:
1. Invite Diva (`911040188325691413`) to your server and make sure it can play in your voice channel.
2. Log in at `https://divabot.xyz/webplayer` in a normal browser (Discord OAuth).
3. Copy the `divabot.xyz` cookies (`diva_session=...; __Secure-next-auth.session-token=...`) into
   `DIVA_COOKIE` in `.env` (keep it secret; never commit it). Optional: `DIVA_BOT_ID`,
   `DIVA_GATEWAY_URL`.
4. Restart the bot. `[sync] Watching Spotify playback ... (backend: diva)` confirms Diva mode.

The integration is unofficial and relies on Diva's current web-player protocol, so it may need
updating if Diva changes it.

## Configuration reference (`.env`)

| Variable | Default | Notes |
| --- | --- | --- |
| `DISCORD_TOKEN` | - | Bot token (required) |
| `GUILD_ID` | - | Register slash commands in one server instantly; empty = global |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | - | From the Spotify dashboard |
| `SPOTIFY_REFRESH_TOKEN` | - | Written by `npm run auth` |
| `SPOTIFY_REDIRECT_URI` | `http://127.0.0.1:8888/callback` | Must match the Spotify app setting |
| `VOLUME` | `0.8` | Discord playback volume, 0 to 1 |
| `SPOTIFY_POLL_MS` | `5000` | How often Spotify playback is checked (min 2000) |
| `YTDLP_PATH` / `FFMPEG_PATH` | `yt-dlp` / `ffmpeg` | Override if not on `PATH` |
| `YTDLP_JS_RUNTIME` | `node` | Passed to `--js-runtimes`. Use `deno`, `node:/usr/bin/node`, or `none` |
| `YTDLP_EXTRA_ARGS` | - | Extra arguments for every yt-dlp call |

## Troubleshooting

- **`Sign in to confirm you're not a bot` or missing formats / "no JS runtime"**: update yt-dlp (`sudo yt-dlp -U`). The official yt-dlp binary needs a JavaScript runtime for full YouTube support; the bot enables Node automatically via `--js-runtimes node`. You can install Deno instead and set `YTDLP_JS_RUNTIME=deno`.
- **`Spotify has no active device`** on `/spotify` or `/sync` commands: Spotify Web API only controls an active device. Open Spotify on your phone/PC, press play once, then retry.
- **Slash commands not showing up**: set `GUILD_ID` and restart, or wait up to an hour for global commands.
- **Bot joins but no sound**: check `journalctl -u discord-spotify-bot -f` for `yt-dlp`/`ffmpeg` errors; confirm `ffmpeg -version` and `yt-dlp --version` work as the `bot` user.
- **`[startup] yt-dlp not found` / `ffmpeg not found`**: install them or set `YTDLP_PATH` / `FFMPEG_PATH`.
- **`Token refresh failed` / `invalid_grant`**: re-run `npm run auth` and restart.
- **Bot disconnected by Discord** (channel deleted, kicked): run `/join` or `/sync on` again.
- **`npm install` fails building native modules**: not expected here; the bot uses pure-JS `opusscript` and `tweetnacl`, no build tools needed.

## Limitations

- Audio is not streamed from Spotify (not permitted by Spotify's terms/DRM); tracks are matched on YouTube, so the version may differ from Spotify's.
- Matched tracks start at 0:00, not Spotify's current position.
- Podcasts/episodes and local files are not mirrored.
- One Spotify account (the one you authorized) drives sync and `/spotify` commands.
- Intended for personal/friend-server use; don't run it as a public bot.
