import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function optional(env, name) {
  const value = env[name];
  return value === undefined || value === '' ? null : value;
}

function clamp(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function parseIdList(value) {
  if (value == null || value === '') return [];
  return String(value)
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  return {
    discordToken: optional(env, 'DISCORD_TOKEN'),
    guildId: optional(env, 'GUILD_ID'),
    allowedUserIds: parseIdList(optional(env, 'ALLOWED_USER_IDS')),
    allowedRoleIds: parseIdList(optional(env, 'ALLOWED_ROLE_IDS')),
    spotifyClientId: optional(env, 'SPOTIFY_CLIENT_ID'),
    spotifyClientSecret: optional(env, 'SPOTIFY_CLIENT_SECRET'),
    spotifyRefreshToken: optional(env, 'SPOTIFY_REFRESH_TOKEN'),
    spotifyRedirectUri: optional(env, 'SPOTIFY_REDIRECT_URI') ?? 'http://127.0.0.1:8888/callback',
    volume: clamp(Number(env.VOLUME ?? 0.8), 0, 1, 0.8),
    deviceName: optional(env, 'SPOTIFY_DEVICE_NAME') ?? 'SolSpotify',
    bitrate: [96, 160, 320].includes(Number(env.SPOTIFY_BITRATE)) ? Number(env.SPOTIFY_BITRATE) : 320,
    // Desktop Spotify + PulseAudio capture (current backend).
    spotifyDesktopDir:
      optional(env, 'SPOTIFY_DESKTOP_DIR') ?? path.join(rootDir, 'data', 'spotify-desktop'),
    pulseServer: optional(env, 'PULSE_SERVER') ?? 'unix:/run/spotify-headless/native',
    pulseMonitorSource: optional(env, 'PULSE_MONITOR_SOURCE') ?? 'solspotify_sink.monitor',
    // Legacy go-librespot settings (unused for playback; kept for older .env files/tests).
    librespotPath: optional(env, 'LIBRESPOT_PATH') ?? 'go-librespot',
    librespotConfigDir: optional(env, 'LIBRESPOT_CONFIG_DIR') ?? path.join(rootDir, 'data', 'go-librespot'),
    librespotApiPort: clamp(Number(env.LIBRESPOT_API_PORT ?? 3678), 1024, 65535, 3678),
    ffmpegPath: optional(env, 'FFMPEG_PATH') ?? 'ffmpeg',
    debugVoice: optional(env, 'DEBUG_VOICE') === '1'
  };
}

export function validateConfig(cfg) {
  if (!cfg.discordToken) {
    throw new Error('DISCORD_TOKEN is missing. Copy .env.example to .env and fill it in.');
  }
  return cfg;
}

export const config = loadConfig();

export const spotifyReady = Boolean(
  config.spotifyClientId && config.spotifyClientSecret && config.spotifyRefreshToken
);

export const spotifyAppReady = Boolean(config.spotifyClientId && config.spotifyClientSecret);
