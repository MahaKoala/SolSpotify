# Diva bridge - technical notes

Optional playback backend that uses the **Diva** music bot (`divabot.xyz`, Discord application
`911040188325691413`) to play audio while this bot keeps doing what it is good at: watching the
Spotify account and turning playback changes into commands.

It exists because YouTube bot-gates datacenter IPs (`Sign in to confirm you're not a bot`), so the
local `yt-dlp` + `ffmpeg` backend cannot stream from a typical VPS. Diva resolves and streams
audio on its own infrastructure; the VPS only sends control messages.

> This integration is unofficial and reverse-engineered from Diva's web player. It can break if
> Diva changes its API or protocol. Use it with your own Diva account at your own risk.

## Architecture

```
Spotify Web API  <--poll--  VPS bot (src/sync.js)
                                |  uses src/diva.js
                                |
                 +--------------+------------------------------+
                 |                                             |
   encrypted GraphQL POST /api/v3                  Socket.IO gateway (msgpack packets)
   https://divabot.xyz  (cookies)                  https://load-balancer-01.divabot.xyz
   query GetWSToken -> wsToken (JWE)               emit "msg" {botId, guildId, action, ...}
                                                   recv "msg" {botId, guildId, type, payload}
                                                                 |
                                                               Diva bot (in the voice channel)
                                                                 |
                                                              Lavalink nodes -> audio
```

The VPS bot itself does **not** join the voice channel in Diva mode; Diva is the only bot in the
channel and plays the audio.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `DIVA_COOKIE` | unset | Cookie header of a logged-in `https://divabot.xyz/webplayer` session. Setting it enables Diva mode. |
| `DIVA_BOT_ID` | `911040188325691413` | Diva application ID to control (use another Diva ID if that bot is the one in your server). |
| `DIVA_GATEWAY_URL` | `https://load-balancer-01.divabot.xyz` | Diva Socket.IO gateway URL. |

When `DIVA_COOKIE` is set, the startup log shows
`[sync] Watching Spotify playback every 5000 ms (backend: diva)` and `commands.js` / `sync.js`
route all playback actions through `src/diva.js`. Without it the original local backend is used.

## Behaviour mapping

| Trigger | Diva action |
| --- | --- |
| `/sync on` (in a voice channel) | `join` `{ voiceChannelId }`, then sync session starts |
| `/join` | `join` `{ voiceChannelId }` |
| Spotify track change (playing) | `play_now` `{ query: "https://open.spotify.com/track/<id>" }` (fallback `"<artists> - <name>"` for local/null ids) |
| Spotify pause / nothing playing | `pause` |
| Spotify resume | `play` |
| Spotify track changed while paused | `stop` |
| `/pause` / `/resume` / `/skip` / `/stop` | `pause` / `play` / `skip` / `stop` |
| `/play <query>` | `join` (if Diva not already in the user's channel) then `play_now` `{ query }` |
| `/queue` | Reads the last `player_state` message pushed by the gateway |
| `/leave` | `stop`, disables sync |

Diva accepts a Spotify track URL as `query` and resolves it to playable audio server-side
(verified: `https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT` played "Never Gonna Give You
Up"). It also accepts plain search strings, YouTube/Spotify links, etc.

## Authentication: `divabot.xyz` web session cookie

The web player uses NextAuth Discord OAuth. After logging in at `https://divabot.xyz/webplayer`
in a browser, two cookies matter:

- `diva_session` (short opaque token)
- `__Secure-next-auth.session-token` (NextAuth session)

Both must be sent as a `Cookie:` header for the GraphQL calls. Extract them from the browser's
cookie store (Firefox stores `moz_cookies.value` in plaintext) and put them in `DIVA_COOKIE`:

```
DIVA_COOKIE=diva_session=...; __Secure-next-auth.session-token=...
```

Sanity checks: `POST https://divabot.xyz/api/auth/db-session` with that cookie returns
`200 {"session":{...}}`; without it returns `401 {"error":"Not authenticated"}`.

## Encrypted GraphQL API (`/api/v3`)

`POST https://divabot.xyz/api/v3` with cookies; plain JSON requests are rejected with
`400 {"error":"Encrypted requests required"}`. The client protocol (implemented in
`src/diva.js` -> `DivaGql`):

1. Keep a `sessionId` (random sha256 hex) and `secret`:
   `secret = sha256hex(sessionId + "client-secret")` (the browser generates the same way when no
   server-issued secret is present).
2. Encrypt the payload `{ query, variables?, operationName? }` as JSON with **AES-256-CBC /
   PKCS#7**:
   - timestamp `ts = Date.now()` (plus a skew offset if the server clock differs),
   - `bucket = (300000 * floor(ts / 300000)).toString(36)`,
   - key = `Buffer.from(sha256hex(secret + ":" + sessionId + ":" + bucket), "hex")`,
   - random 16-byte IV,
   - `sig = sha256hex(sessionId + ts).slice(0, 8)` (8 hex chars).
3. Wrap in the protobuf message `EncryptedRequest` and XOR the encoded bytes with the raw bytes
   of `sha256(sessionId + ":xor-layer")`:

   ```proto
   message EncryptedRequest {
     bytes  pad1 = 1;       // random 16-64 bytes (decoy)
     bytes  data = 2;       // AES ciphertext
     uint32 flags = 3;      // random (decoy)
     bytes  iv = 4;         // 16-byte IV
     bytes  pad2 = 5;       // random 8-32 bytes (decoy)
     uint64 timestamp = 6;
     bytes  sig = 7;        // raw bytes of sig (4 bytes)
     bytes  pad3 = 8;       // random 24-128 bytes (decoy)
     uint32 version = 9;    // random (decoy)
   }
   ```

   POST with `Content-Type: application/x-protobuf`, `X-Session-Id: <sessionId>` (plus
   `Cookie`, `Origin: https://divabot.xyz`, `Referer`, browser UA). Inside Discord's embedded
   Activity the browser also sends `Authorization: Bearer <token>` and `X-Diva-Session`, but those
   come from the Activity SDK and are not needed for a normal logged-in browser session.
4. Responses are protobuf `EncryptedResponse` (same fields), XOR-decoded with the same keystream
   and AES-decrypted with the key derived from the response `timestamp`.
5. If the server answers 400 because of clock skew, the client reads the HTTP `Date` header,
   updates its skew offset and retries once.

Query used to get the gateway token:

```graphql
query GetWSToken {
  wsToken { token expiresAt }
}
```

`wsToken.token` is a JWE (compact 5-part token) valid for roughly 15 minutes; it is cached until
about a minute before `expiresAt` and refreshed on `unauthorized` connect errors. Other operations
observed in the web player's bundle (not used by the bot yet): `GET_PLAYER_STATE`, `GET_QUEUE`,
`GET_GUILD_WEBPLAYER_INFO`, `SEARCH`, `LAVALINK_SEARCH`, `LAVALINK_SEARCH_WITH_SOURCE`,
`LAVALINK_LOAD_PLAYLIST`, `GET_SESSION`, plus dashboard/playlist mutations.

## Socket.IO gateway

- URL: `https://load-balancer-01.divabot.xyz` (Socket.IO v4 / Engine.IO v4, `path: /socket.io/`).
- Auth: `io(url, { auth: (cb) => cb({ token: wsToken }) })`. `connect_error` messages seen in the
  bundle's error mapper: `unauthorized`, `too_many_connections`, `too_many_connections_for_user`.
- **Custom msgpack parser**: Diva's web player passes a custom Socket.IO parser that encodes whole
  Socket.IO packets as **MessagePack binary** frames (protocol 5 packet objects like
  `{ type: 0, data: { token }, nsp: "/" }`, events `{ type: 2, data: ["msg", {...}], nsp: "/" }`).
  The standard JSON parser does **not** work: the server closes the transport right after the
  connect packet. `src/diva.js` supplies an `Encoder`/`Decoder` pair using `@msgpack/msgpack`
  passed as `parser`.
- Client -> server:
  - event `msg`: `{ botId, guildId, action, ...params }`
  - event `leave`: `{ botId, guildId }` (sent when releasing a guild subscription)
- Server -> client, event `msg`: `{ botId, guildId, type, payload }`
  - `type: "player_state"` - payload keys: `playing`, `currentTrack {title, author, duration, uri,
    thumbnail, encoded}`, `position`, `stateAt`, `trackClock`, `tempo`, `volume`, `speed`,
    `equalizer`, `pitch`, `rate`, `activeFilters`, `autoplay`, `loopMode`, `queueSize`,
    `previousTrack`, `voiceRegion`, `voicePing`, `shardId`, `nodeId`, `musicLogs`, `queue`,
    `previousTracks`. Pushed frequently (also in response to `get_state`).
  - `type: "status"` - payload keys: `userVc`, `playerExists`, `botVc`, `sameVc`, `listeners`,
    `botChannelName`, ...
  - `type: "notification"` - `{ type, message }` messages (e.g. `Connected to voice channel`).
- Actions seen in the web player's control code:
  - read: `status`, `get_state`
  - voice: `join { voiceChannelId }`, `recreate_player`, `change_voice_region`
  - transport: `play_now { query }`, `add_track { query }` / `add_track { tracks: [...], playFirst,
    source }`, `add_playlist { query }`, `play`, `pause`, `stop`, `skip`, `previous`,
    `play_now_index { index }`, `remove_track { index }`, `reorder_queue { from, to }`,
    `clear_queue`
  - audio: `volume { volume }`, `seek { position }`, `shuffle`, `loop { loopMode }`, `autoplay`,
    `set_filter { filter, enabled }` / `{ filter: "timescale", speed, pitch, rate }` /
    `{ filter: "reset" }`, `set_equalizer { bands }`

## Implementation layout (`src/diva.js`)

- `DivaGql` - encrypted GraphQL client (AES/protobuf/XOR, cookie header, clock-skew retry).
- `msgpackParser` - Socket.IO parser compatible with Diva's binary packets.
- `runtime` - cached GraphQL token, socket, connecting promise, subscribed guilds, last
  `player_state` and `status` per guild.
- `ensureConnected(guildId)` - lazily creates one Socket.IO connection for the process (reconnect
  enabled, token refresh in the auth callback), subscribes the guild (`status` + `get_state`).
- Action helpers: `join`, `playNow`, `addTrack`, `play`, `pause`, `skip`, `stop`.
- Helpers: `queryForSpotify(state)` (builds the Spotify track URL or a text fallback),
  `getPlayerState(guildId)`, `getStatus(guildId)`, `isConnected()`.

`src/sync.js` calls Diva instead of `src/voice.js` when `divaReady`; `src/commands.js` forwards the
Discord slash commands and renders `/queue` from Diva state.

## Operational notes

- The cookie session expires; if the bot logs `[diva] ... unauthorized` or GraphQL HTTP 401,
  log in again at `https://divabot.xyz/webplayer` and update `DIVA_COOKIE`.
- Diva must be a member of the guild and allowed to join the user's voice channel.
- If Diva is in the channel already, `join` with a different channel id moves it; the bot sends
  `join` on `/sync on` and `/join`.
- Only one gateway connection per bot process is used for all guilds; guild ids are tracked in
  `runtime.guilds` so reconnects re-subscribe (`status` + `get_state`).
- `DIVA_COOKIE` must stay in `.env` only (never commit it or paste it into docs/logs).
