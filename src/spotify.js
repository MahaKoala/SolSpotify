import { config } from './config.js';
import { logWarn } from './redact.js';

const API_BASE = 'https://api.spotify.com/v1';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';

let userToken = null;
let appToken = null;

function basicAuthHeader() {
  return `Basic ${Buffer.from(`${config.spotifyClientId}:${config.spotifyClientSecret}`).toString('base64')}`;
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { response, data };
}

function spotifyError(response, data, fallback) {
  let detail = null;
  if (data && typeof data === 'object') {
    if (data.error && typeof data.error === 'object' && data.error.message) {
      detail = data.error.message;
    } else if (data.error_description) {
      detail = data.error_description;
    } else if (typeof data.error === 'string') {
      detail = data.error;
    }
  } else if (typeof data === 'string' && data) {
    detail = data;
  }
  const error = new Error(detail ?? response.statusText ?? fallback);
  error.status = response.status;
  return error;
}

export function friendlySpotifyError(error) {
  const message = error?.message ?? String(error);
  if (/No active device/i.test(message)) {
    return 'Spotify has no active device. Open Spotify, choose the SolSpotify speaker, then try again.';
  }
  if (error?.status === 401 || /token|invalid_grant/i.test(message)) {
    return 'Spotify Web API login is missing, expired, or invalid. Re-run the optional Web API auth flow and update SPOTIFY_REFRESH_TOKEN.';
  }
  if (error?.status === 403) {
    return `Spotify refused the request (needs Premium or a missing permission): ${message}`;
  }
  return `Spotify error: ${message}`;
}

export async function getUserAccessToken() {
  if (userToken && Date.now() < userToken.expiresAt - 60_000) return userToken.accessToken;
  if (!config.spotifyRefreshToken) {
    throw new Error('SPOTIFY_REFRESH_TOKEN is not set.');
  }
  const { response, data } = await fetchJson(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: config.spotifyRefreshToken
    }).toString()
  });
  if (!response.ok) {
    const error = spotifyError(response, data, 'Token refresh failed');
    error.message = `Token refresh failed: ${error.message}`;
    throw error;
  }
  if (data.refresh_token && data.refresh_token !== config.spotifyRefreshToken) {
    config.spotifyRefreshToken = data.refresh_token;
    logWarn('[spotify] Spotify rotated the refresh token. Update SPOTIFY_REFRESH_TOKEN in .env; the new value is not printed.');
  }
  userToken = {
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000
  };
  return userToken.accessToken;
}

export async function getAppAccessToken() {
  if (appToken && Date.now() < appToken.expiresAt - 60_000) return appToken.accessToken;
  const { response, data } = await fetchJson(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }).toString()
  });
  if (!response.ok) throw spotifyError(response, data, 'App token request failed');
  appToken = {
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000
  };
  return appToken.accessToken;
}

async function userApi(path, { method = 'GET', body } = {}) {
  const accessToken = await getUserAccessToken();
  const { response, data } = await fetchJson(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (!response.ok) throw spotifyError(response, data, `Request failed (${method} ${path})`);
  return data;
}

export async function getPlayerState() {
  const data = await userApi('/me/player/currently-playing');
  const item = data?.item;
  if (!item || item.type !== 'track') return null;
  return {
    isPlaying: Boolean(data.is_playing),
    trackId: item.id ?? `local:${item.name}`,
    trackName: item.name,
    artists: (item.artists ?? []).map((artist) => artist.name),
    progressMs: data.progress_ms ?? 0,
    deviceName: data.device?.name ?? null
  };
}
