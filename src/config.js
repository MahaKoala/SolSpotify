import 'dotenv/config';

function optional(name) {
  const value = process.env[name];
  return value === undefined || value === '' ? null : value;
}

function clamp(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export const config = {
  discordToken: optional('DISCORD_TOKEN'),
  guildId: optional('GUILD_ID'),
  spotifyClientId: optional('SPOTIFY_CLIENT_ID'),
  spotifyClientSecret: optional('SPOTIFY_CLIENT_SECRET'),
  spotifyRefreshToken: optional('SPOTIFY_REFRESH_TOKEN'),
  spotifyRedirectUri: optional('SPOTIFY_REDIRECT_URI') ?? 'http://127.0.0.1:8888/callback',
  volume: clamp(Number(process.env.VOLUME ?? 0.8), 0, 1, 0.8),
  spotifyPollMs: clamp(Number(process.env.SPOTIFY_POLL_MS ?? 5000), 2000, 600000, 5000),
  ytdlpPath: optional('YTDLP_PATH') ?? 'yt-dlp',
  ffmpegPath: optional('FFMPEG_PATH') ?? 'ffmpeg',
  ytdlpJsRuntime: optional('YTDLP_JS_RUNTIME') ?? 'node',
  ytdlpExtraArgs: (optional('YTDLP_EXTRA_ARGS') ?? '').split(/\s+/).filter(Boolean),
  divaCookie: optional('DIVA_COOKIE'),
  divaBotId: optional('DIVA_BOT_ID') ?? '911040188325691413',
  divaGatewayUrl: optional('DIVA_GATEWAY_URL') ?? 'https://load-balancer-01.divabot.xyz'
};

export const spotifyReady = Boolean(
  config.spotifyClientId && config.spotifyClientSecret && config.spotifyRefreshToken
);

export const spotifyAppReady = Boolean(config.spotifyClientId && config.spotifyClientSecret);

export const divaReady = Boolean(config.divaCookie);
