# Session notes - 2026-12-21 / 2026-12-22

Working notes from building, deploying and debugging the Spotify-controlled Discord music bot,
plus the investigation into using the Diva music bot as a playback backend. No secrets, host
addresses or credentials are recorded here on purpose (see `.env.example` for the variable list).

## 1. What the bot is

Node.js 20+ bot (`discord.js` v14, `@discordjs/voice` 0.19.x) that:

- Mirrors a Spotify account into a Discord voice channel: `/sync on` polls
  `GET /me/player/currently-playing` (5 s default, `SPOTIFY_POLL_MS`) and reacts to
  track change / play / pause transitions.
- Controls Spotify from Discord: `/spotify status|pause|resume|next|previous|play|volume`.
- Also plays YouTube directly: `/play <query|url|spotify track link>` using `yt-dlp` + `ffmpeg`
  (Ogg Opus 48 kHz stereo, 128 kbps), with `/join`, `/leave`, `/pause`, `/resume`, `/skip`,
  `/stop`, `/queue`, `/help`.

OAuth scopes requested by `npm run auth`: `user-read-currently-playing user-modify-playback-state`
(`scripts/spotify-auth.js`; encodes spaces as `%20`, since `+` was rejected with `invalid_scope`).
The script serves `http://127.0.0.1:8888/callback` and also redirects from `http://127.0.0.1:8888/go`
(short link) to avoid copy/paste mangling of long authorize URLs.

## 2. Repository layout

| Path | Purpose |
| --- | --- |
| `src/index.js` | Entry point: login, slash-command registration, guild join/leave logging, shutdown |
| `src/commands.js` | Slash command definitions + handlers (voice channel resolved via `guild.voiceStates.cache`) |
| `src/voice.js` | Voice connection, AudioPlayer, queue, stream lifecycle (Ogg Opus pipeline) |
| `src/ytdlp.js` | `yt-dlp` search/resolve (`resolveTrack`, 4 retries for searches) and audio stream spawn (`spawnAudioStream`) |
| `src/spotify.js` | Spotify Web API client, token refresh, friendly error messages |
| `src/sync.js` | Spotify polling loop, per-guild sync sessions, maps Spotify state to voice/queue actions |
| `src/config.js` | `.env` parsing (`dotenv`) |
| `deploy/install-vps.sh` | One-shot Ubuntu/Debian installer |
| `deploy/discord-spotify-bot.service` | systemd unit (User=bot, WorkingDirectory/EnvironmentFile `/opt/discord-spotify-bot`) |
| `scripts/spotify-auth.js` | Local OAuth helper that writes `SPOTIFY_REFRESH_TOKEN` into `.env` |

Repo commits: `1d31a06` initial import, `eb299ac` DAVE voice support + playback hardening.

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
  `YTDLP_EXTRA_ARGS`, `DEBUG_VOICE=1`.
- Update flow on the VPS:
  `git fetch --depth 1 origin main && git reset --hard FETCH_HEAD && npm ci --omit=dev &&
  systemctl restart discord-spotify-bot`.
- Startup log should show `[bot] Logged in as ...`, `[commands] Registered 11 slash commands`,
  `[sync] Watching Spotify playback every 5000 ms.`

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
     providers are considered broken), the reliable fix is a `cookies.txt` from a logged-in
     (burner) YouTube account via the "Get cookies.txt LOCALLY" extension. Not done yet.
   - `resolveTrack` now retries searches up to 4 times (`yt-dlp` `--js-runtimes node` by default),
     and `sync.js` resets `lastTrackId`/`lastIsPlaying` on failure so the next poll retries.
7. Voice diagnostics: `DEBUG_VOICE=1` enables `@discordjs/voice` debug logging on the connection.
   (The ESM build `dist/index.mjs` is what is loaded; CJS `dist/index.js` is unused. Temporary
   console.log patches applied to `node_modules` for debugging were removed by `npm ci`.)

## 5. Diva investigation (Discord app `911040188325691413`)

Goal: understand how Diva (`divabot.xyz`) plays music, and see if it can be driven to play the
track currently playing on Spotify.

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
  feature.
- No public HTTP API is documented; status/web pages are Next.js apps.

### Diva web player protocol (reverse-engineered from the Next.js bundles)

`https://divabot.xyz/webplayer` is a remote control for a Diva bot in a guild:

1. **Login**: NextAuth Discord OAuth on `divabot.xyz` (`/login`, popup at `/auth/popup`), giving
   a browser session cookie. `POST /api/auth/db-session` returns 401 `"Not authenticated"`
   without it.
2. **GraphQL API**: `POST https://divabot.xyz/api/v3` with `credentials: include`; plain requests
   are rejected with `400 {"error":"Encrypted requests required"}`. The client:
   - keeps `sessionId` (random sha256) and `secret = sha256(sessionId + "client-secret")` (or a
     server-issued token from the Discord Activity login flow),
   - builds body `{query, variables, operationName}` -> JSON -> AES-256-CBC (PKCS#7) with
     key `sha256(secret + ":" + sessionId + ":" + timeBucket36)` where
     `timeBucket36 = (300000 * floor(ts/300000)).toString(36)`, random 16-byte IV hex, and
     `s = sha256(sessionId + ts).slice(0, 8)`,
   - wraps `{pad1, data, flags, iv, pad2, timestamp, sig, pad3, version}` as protobuf
     (`EncryptedRequest`), XORs the encoded bytes with `sha256(sessionId + ":xor-layer")`, and
     posts with `Content-Type: application/x-protobuf` + `X-Session-Id: <sessionId>`
     (`Authorization: Bearer ...` + `X-Diva-Session` only inside Discord Activity).
   - Responses are the same envelope (`EncryptedResponse`), XOR-decoded then AES-decrypted.
   - Useful query: `query GetWSToken { wsToken { token expiresAt } }`. Other ops seen:
     `GET_PLAYER_STATE`, `GET_QUEUE`, `GET_GUILD_WEBPLAYER_INFO`, `LAVALINK_SEARCH`,
     `LAVALINK_SEARCH_WITH_SOURCE`, `LAVALINK_LOAD_PLAYLIST`, `SEARCH`, `GET_SESSION`.
3. **Gateway**: Socket.IO (`socket.io-client` v4, auth callback returns `{ token: wsToken }`) to
   `https://load-balancer-01.divabot.xyz` (or per-bot `socket2451.divabot.xyz` for Diva 1).
   Client emits event `msg` with `{ botId, guildId, action, ...params }`, and `leave`
   `{ botId, guildId }`. Server emits `msg` with `{ botId, guildId, type, payload }`
   (e.g. `state`, `autoplay`, `notification`). `connect_error` messages include `unauthorized`,
   `too_many_connections`, `too_many_connections_for_user`.
   Actions observed in the web player:
   `status`, `get_state`, `join {voiceChannelId}`, `play`, `pause`, `stop`, `skip`, `previous`,
   `play_now {query}`, `add_track {query | tracks[], playFirst, source}`, `add_playlist {query}`,
   `remove_track {index}`, `play_now_index {index}`, `reorder_queue {from,to}`, `clear_queue`,
   `volume {volume}`, `seek {position}`, `shuffle`, `loop {loopMode}`, `autoplay`,
   `set_filter`, `set_equalizer`, `recreate_player`, `change_voice_region`.
   `query` can be a song name or a link; Diva resolves it server-side.

### Proposed "Diva bridge" for Spotify sync

- Our bot remains the Spotify watcher/controller but stops streaming audio itself:
  - `/sync on` (while the user is in a voice channel): send Diva `join {voiceChannelId}` for the
    configured `DIVA_BOT_ID` (default `911040188325691413`).
  - On Spotify track change: send `play_now {query: "https://open.spotify.com/track/<id>"}`
    (fallback `"<artists> - <name>"` for local/null ids). Diva resolves/streams the track on its
    own infrastructure.
  - Spotify pause/resume -> `pause` / `play`; skip -> `skip`; stop -> `stop`.
  - `/pause`, `/resume`, `/skip`, `/stop` in Discord can forward the same actions when Diva mode
    is active; `/queue` can read Diva's state from `get_state` messages.
- Config to add: session cookie (`DIVA_COOKIE`), `DIVA_BOT_ID`, `DIVA_GUILD_ID` (defaults to
  `GUILD_ID`), optional gateway URL override.
- Notes: unofficial integration against Diva's web player protocol; can break if Diva changes it.
  The session cookie must stay in `.env` only.

## 6. Current status (end of session)

- Bot deployed and active on the VPS (`discord-spotify-bot.service`), logged in, 11 slash commands
  registered in the guild, Spotify polling working, voice connection reaches `ready` with DAVE.
- Local copy on the dev PC is stopped (to avoid two gateway sessions).
- Direct playback from the VPS is still blocked by YouTube bot-gating (WARP egress blocked too).
- Diva bot is invited to the server and connected to the same voice channel as SpotifyBot. The
  Diva web player was logged in only inside the Discord app (embedded), so no `divabot.xyz`
  cookie was found in the browser (Firefox profile `ojzqj1v9.default-release` cookies.sqlite has
  no `divabot` rows).

### Next steps

1. Log in to `https://divabot.xyz/webplayer` in a normal **Firefox** window (not Private, not the
   Discord app) and authorize with Discord. Cookie DB on the dev PC (plaintext `moz_cookies.value`):
   `C:\Users\solan\AppData\Roaming\Mozilla\Firefox\Profiles\ojzqj1v9.default-release\cookies.sqlite`.
2. Extract the `divabot.xyz` session cookie, verify `POST /api/auth/db-session` and encrypted
   `GET_WS_TOKEN`, then connect to the gateway and test `get_state` / `join` / `play_now`.
3. Implement `src/diva.js` (encrypted GraphQL client + Socket.IO gateway client) and wire it into
   `src/sync.js` / `src/commands.js` behind a Diva mode flag; store cookie in `.env`.
4. Push, deploy (`git fetch/reset` + `npm ci` + restart), and verify Spotify -> Diva sync
   end to end (track change, pause, resume, skip).
5. Optional fallback: YouTube `cookies.txt` (burner account, `--cookies` in `YTDLP_EXTRA_ARGS`)
   would make direct streaming work again.

## 7. Security notes

- `.env`, cookies, bot/Spotify tokens and SSH keys are never committed (`.gitignore` covers
  `.env`; keep any cookie files outside the repo).
- Credentials shared in chat during setup (Discord bot token, Spotify client secret, GitHub PAT,
  VPS SSH key) should be rotated once the work is verified.
