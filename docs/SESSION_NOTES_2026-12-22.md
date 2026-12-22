# Session notes - 2026-12-21 / 2026-12-22

Working notes from building, deploying and debugging the Spotify-controlled Discord music bot,
plus the Diva investigation and the Diva-bridge playback backend. No secrets, host addresses or
credentials are recorded here on purpose (see `.env.example` for the variable list).

## 0. Branches and ownership

- `main` - shared baseline (code before the Diva bridge).
- `main-sol` - this work (the SpotifyBot branch). The VPS checkout tracks `main-sol`.
- `main-mo` - reserved for another AI working in a different direction.
- Each branch is meant to be fully functional on its own; merge the preferred one into `main`
  later.

## 1. What the bot is

Node.js 20+ bot (`discord.js` v14, `@discordjs/voice` 0.19.x) that:

- Mirrors a Spotify account into a Discord voice channel: `/sync on` polls
  `GET /me/player/currently-playing` (5 s default, `SPOTIFY_POLL_MS`) and reacts to
  track change / play / pause transitions.
- Controls Spotify from Discord: `/spotify status|pause|resume|next|previous|play|volume`.
- Plays audio through one of two backends:
  - **Local** (default): `/play <query|url|spotify track link>` and Spotify sync are streamed by
    the bot itself via `yt-dlp` + `ffmpeg` (Ogg Opus 48 kHz stereo, 128 kbps), with `/join`,
    `/leave`, `/pause`, `/resume`, `/skip`, `/stop`, `/queue`, `/help`.
  - **Diva bridge** (`DIVA_COOKIE` set): the Diva music bot (`divabot.xyz`, app id
    `911040188325691413`) joins the voice channel and plays the audio while this bot forwards
    Spotify changes and slash commands to it. See section 5 and `docs/DIVA_BRIDGE.md`.

OAuth scopes requested by `npm run auth`: `user-read-currently-playing user-modify-playback-state`
(`scripts/spotify-auth.js`; encodes spaces as `%20`, since `+` was rejected with `invalid_scope`).
The script serves `http://127.0.0.1:8888/callback` and also redirects from `http://127.0.0.1:8888/go`
(short link) to avoid copy/paste mangling of long authorize URLs.

## 2. Repository layout

| Path | Purpose |
| --- | --- |
| `src/index.js` | Entry point: login, slash-command registration, guild join/leave logging, shutdown |
| `src/commands.js` | Slash command definitions + handlers; forwards to Diva when Diva mode is active |
| `src/voice.js` | Local backend: voice connection, AudioPlayer, queue, stream lifecycle |
| `src/ytdlp.js` | `yt-dlp` search/resolve (`resolveTrack`, 4 retries for searches) and audio stream spawn |
| `src/spotify.js` | Spotify Web API client, token refresh, friendly error messages |
| `src/sync.js` | Spotify polling loop, per-guild sync sessions, maps Spotify state to backend actions |
| `src/diva.js` | Diva bridge: encrypted GraphQL client, msgpack Socket.IO gateway client, action helpers |
| `src/config.js` | `.env` parsing (`dotenv`) |
| `deploy/install-vps.sh` | One-shot Ubuntu/Debian installer |
| `deploy/discord-spotify-bot.service` | systemd unit (User=bot, WorkingDirectory/EnvironmentFile `/opt/discord-spotify-bot`) |
| `scripts/spotify-auth.js` | Local OAuth helper that writes `SPOTIFY_REFRESH_TOKEN` into `.env` |
| `docs/DIVA_BRIDGE.md` | Technical documentation of the Diva bridge protocol and implementation |

## 3. Deployment

- Target: Ubuntu 26.04 x86_64 VPS, Node v22.24.0 (`/usr/local/bin/node`), ffmpeg 8.0.1 with
  `libopus`, official `yt-dlp` binary 2026.12.12 (`/usr/local/bin/yt-dlp`, self-updating via
  `yt-dlp -U`), git clone into `/opt/discord-spotify-bot`.
- `sudo bash deploy/install-vps.sh /opt/discord-spotify-bot` installs ffmpeg/curl, Node 22 if
  missing, yt-dlp, creates the `bot` system user, copies the app, runs `npm ci --omit=dev`,
  renders the systemd unit (node path + app dir) and enables `discord-spotify-bot`.
- `.env` lives at `/opt/discord-spotify-bot/.env`, `bot:bot`, mode `600`. Required keys:
  `DISCORD_TOKEN`, `GUILD_ID` (instant guild command registration), `SPOTIFY_CLIENT_ID`,
  `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REFRESH_TOKEN`, `SPOTIFY_REDIRECT_URI`. Optional:
  `VOLUME`, `SPOTIFY_POLL_MS`, `YTDLP_PATH`, `FFMPEG_PATH`, `YTDLP_JS_RUNTIME` (default `node`),
  `YTDLP_EXTRA_ARGS`, `DIVA_COOKIE`, `DIVA_BOT_ID`, `DIVA_GATEWAY_URL`, `DEBUG_VOICE=1`.
- Update flow on the VPS (tracks `main-sol`):
  `git fetch --depth 1 origin main-sol && git reset --hard FETCH_HEAD && npm ci --omit=dev &&
  systemctl restart discord-spotify-bot`.
- Startup log should show `[bot] Logged in as ...`, `[commands] Registered 11 slash commands`,
  `[sync] Watching Spotify playback every 5000 ms (backend: local|diva).`

## 4. Issues hit during live testing and fixes

1. **Spotify OAuth `invalid_scope`** - Spotify's authorize endpoint rejected `+`-separated scopes;
   fixed by emitting `%20` between scopes. Long authorize URLs also got mangled between chat and
   browser, so the auth helper prints `http://127.0.0.1:8888/go` as a short redirect.
2. **Discord invite via desktop app** failed with `Invalid scope: applications`; adding the bot
   has to be done in a normal browser. A stale Server Settings -> Integrations entry for the bot
   had to be removed before the invite actually stuck.
3. **Voice connection stuck `signalling -> connecting -> signalling`** with no audio (no green
   ring). Root causes:
   - The host PC was dual-homed (Ethernet + Wi-Fi on the same subnet) which breaks Discord voice
     UDP; on the VPS the remaining cause was visible once the voice library debug was enabled:
     WebSocket close **`4017: E2EE/DAVE protocol required`**.
   - Fixed by upgrading `@discordjs/voice` 0.18.0 -> 0.19.2 (adds `@snazzah/davey`, DAVE
     end-to-end-encryption handshake). After the upgrade the VPS logs show
     `connection connecting -> ready` and `[DAVE] Transition executed (v1 -> v1)`.
4. **`interaction.member.voice` undefined** in `/join`/`/play`/`/sync` - the member object is not
   a fully hydrated GuildMember here; switched to
   `guild.voiceStates.cache.get(userId)?.channel` with a `guild.members.resolve()` fallback.
5. **`FFmpeg/avconv not found!` from `prism-media`** - `createAudioResource(..., { inlineVolume: true })`
   forced the voice library to spawn `ffmpeg` from `PATH` to reach the volume transformer. Fixed by
   dropping `inlineVolume` and applying `-filter:a volume=<VOLUME>` in our own ffmpeg invocation.
6. **YouTube `Sign in to confirm you're not a bot` on the VPS IP** - all `player_client` values
   tested (tv, tv_simply, web_safari, android_vr, ios, mweb, android, web_embedded, defaults
   `tv_samsung,visionos`) were bot-gated. Tried:
   - Cloudflare WARP in proxy mode (`warp-cli mode proxy`, `YTDLP_EXTRA_ARGS=--proxy socks5h://127.0.0.1:40000`):
     worked briefly, then the WARP egress IP was blocked too (search API 403, "Requested format is
     not available").
   - SoundCloud fallback (`scsearch1:`): official uploads are 30 s previews and many tracks are
     DRM-protected.
   - Per yt-dlp guidance for late 2026 (bot-gating happens before PO tokens; both wiki POT
     providers are considered broken), the reliable local fix would be a `cookies.txt` from a
     logged-in (burner) YouTube account via the "Get cookies.txt LOCALLY" extension. Not done;
     the Diva bridge replaces the local backend instead.
   - `resolveTrack` retries searches up to 4 times (`yt-dlp` `--js-runtimes node` by default),
     and `sync.js` resets `lastTrackId`/`lastIsPlaying` on failure so the next poll retries.
7. Voice diagnostics: `DEBUG_VOICE=1` enables `@discordjs/voice` debug logging on the connection.
   (The ESM build `dist/index.mjs` is what is loaded; CJS `dist/index.js` is unused.)

## 5. Diva investigation and bridge

Goal: understand how Diva (`divabot.xyz`) plays music, and make it play the track currently
playing on Spotify.

### How Diva plays music

- Diva is a `discord.js` bot backed by **self-hosted Lavalink v4** nodes (public repo:
  `Diva-Development/client`, a fork of `Tomato6966/lavalink-client`). Commits show multi-node
  geo-routing by Discord voice region, Redis-backed queue state, node switching / voice handshake
  fallback, and DAVE support.
- It runs as multiple bot applications (Diva 1-6 + 4 premium bots; status page lists 10
  components), so load is split across apps and nodes.
- Audio extraction is server-side on Diva's infrastructure with Lavalink source plugins
  (YouTube source + LavaSrc-style metadata sources for Spotify/Apple Music/Deezer/Tidal). That is
  why YouTube bot-gating on a random VPS IP does not affect it.
- The **Spotify account linking** on Diva's dashboard (Discord Connections -> Spotify -> Connect)
  only unlocks playing your public Spotify playlists (`/spotify` command) and premium
  `/defaultplaylist` + `/autoplay`. There is **no built-in live "follow my Spotify playback"**
  feature and no documented public API.

### Diva web player protocol (reverse-engineered)

`https://divabot.xyz/webplayer` is a remote control for a Diva bot in a guild. Full technical
details are in `docs/DIVA_BRIDGE.md`; summary:

1. **Login**: NextAuth Discord OAuth on `divabot.xyz`, giving the browser cookies `diva_session`
   and `__Secure-next-auth.session-token` (`POST /api/auth/db-session` returns
   `401 "Not authenticated"` without them).
2. **Encrypted GraphQL**: `POST https://divabot.xyz/api/v3` with the cookies; plain requests get
   `400 {"error":"Encrypted requests required"}`. Bodies are JSON GraphQL encrypted with
   AES-256-CBC (key derived from a per-session secret/sessionId/time bucket), wrapped in an
   `EncryptedRequest` protobuf and XORed with `sha256(sessionId + ":xor-layer")`.
   `query GetWSToken { wsToken { token expiresAt } }` returns a JWE gateway token (~15 min).
3. **Socket.IO gateway**: `https://load-balancer-01.divabot.xyz` (engine.io v4) with
   `auth: { token }` and **a custom msgpack parser**: Socket.IO packets are MessagePack binary
   frames, not JSON text (a standard parser gets the transport closed right after CONNECT).
   Client emits `msg` `{ botId, guildId, action, ...params }`; server emits `msg`
   `{ botId, guildId, type, payload }` (`type` = `player_state`, `status`, `notification`).
   Actions include `join {voiceChannelId}`, `play_now {query}`, `add_track`, `play`, `pause`,
   `stop`, `skip`, `previous`, `volume`, `seek`, `shuffle`, `loop`, `autoplay`, `set_filter`,
   `set_equalizer`, `remove_track`, `play_now_index`, `reorder_queue`, `clear_queue`, `status`,
   `get_state`, `recreate_player`, `change_voice_region`.

### Diva bridge (implemented in `src/diva.js`)

- `DIVA_COOKIE` in `.env` enables Diva mode. The bot then routes sync and voice commands to Diva
  instead of `src/voice.js`; SpotifyBot itself stays out of the voice channel and Diva is the only
  bot in the channel.
- `/sync on` / `/join` -> Diva `join { voiceChannelId }`.
- Spotify track change -> Diva `play_now { query: "https://open.spotify.com/track/<id>" }`
  (fallback `"<artists> - <name>"`); Spotify pause/resume -> `pause`/`play`; pause on new track ->
  `stop`.
- `/play`, `/pause`, `/resume`, `/skip`, `/stop` forward to Diva; `/queue` renders the latest
  Diva `player_state` message (current track + queue, "Source: Diva").
- Verified: `play_now` with `https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT` made Diva
  play "Never Gonna Give You Up"; the deployed VPS logged
  `[sync] Watching Spotify playback every 5000 ms (backend: diva)` and
  `[diva:<guild>] Connected to voice channel` after `/join`.

## 6. Current status (end of session)

- Branch `main-sol` contains the bot + local backend + Diva bridge + docs.
- VPS deployed from `main-sol` (commit `0dd002e`), service active, Diva mode enabled
  (`DIVA_COOKIE` in `.env` on the VPS). Local copy on the dev PC is stopped.
- Diva bot is in the server, connected to the voice channel, and responds to the bridge (`join`
  and `play_now` tested). Spotify polling works.
- Open item: end-to-end verification of Spotify -> Diva sync in Discord (play/pause/skip) was
  paused by the user; no further VPS changes were made after the bridge deploy.

### Next steps

1. Test `/sync on` while Spotify is playing; confirm Diva switches tracks, pauses/resumes/skips
   with Spotify, and `/queue`, `/pause`, `/resume`, `/skip`, `/stop` forward correctly.
2. Keep the `DIVA_COOKIE` session fresh (re-login at `https://divabot.xyz/webplayer` if the logs
   show `unauthorized` / GraphQL 401).
3. Optional local-backend fallback: YouTube `cookies.txt` (burner account) via
   `YTDLP_EXTRA_ARGS=--cookies ...` if direct streaming is preferred again.
4. When ready, compare `main-sol` with `main-mo` and merge the chosen branch into `main`.

## 7. Security notes

- `.env`, cookies, bot/Spotify tokens and SSH keys are never committed (`.gitignore` covers
  `.env`; `DIVA_COOKIE` lives only in `.env`).
- Credentials shared in chat during setup (Discord bot token, Spotify client secret, GitHub PAT,
  VPS SSH key) should be rotated once the work is verified.
