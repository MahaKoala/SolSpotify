import { config } from './config.js';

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
    return 'Spotify has no active device. Open Spotify on your phone or computer, press play once, then try again.';
  }
  if (error?.status === 401 || /token|invalid_grant/i.test(message)) {
    return 'Spotify login is missing, expired, or invalid. Re-run "npm run auth" and update SPOTIFY_REFRESH_TOKEN.';
  }
  if (error?.status === 403) {
    return `Spotify refused the request (needs Premium or a missing permission): ${message}`;
  }
  return `Spotify error: ${message}`;
}

export async function getUserAccessToken() {
  if (userToken && Date.now() < userToken.expiresAt - 60_000) return userToken.accessToken;
  if (!config.spotifyRefreshToken) {
    throw new Error('SPOTIFY_REFRESH_TOKEN is not set. Run "npm run auth" first.');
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
    console.warn(
      '[spotify] Spotify rotated the refresh token. Update SPOTIFY_REFRESH_TOKEN in .env to:',
      data.refresh_token
    );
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

export async function getTrack(trackId) {
  const accessToken = await getAppAccessToken();
  const { response, data } = await fetchJson(`${API_BASE}/tracks/${encodeURIComponent(trackId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!response.ok) throw spotifyError(response, data, 'Spotify track lookup failed');
  return {
    id: data.id,
    name: data.name,
    artists: (data.artists ?? []).map((artist) => artist.name)
  };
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

export async function setSpotifyPlaying(playing) {
  await userApi(`/me/player/${playing ? 'play' : 'pause'}`, { method: 'PUT' });
}

export async function skipSpotifyTrack() {
  await userApi('/me/player/next', { method: 'POST' });
}

export async function previousSpotifyTrack() {
  await userApi('/me/player/previous', { method: 'POST' });
}

export async function setSpotifyVolume(percent) {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  await userApi(`/me/player/volume?volume_percent=${clamped}`, { method: 'PUT' });
}

export async function searchSpotifyTrack(query) {
  const data = await userApi(`/search?q=${encodeURIComponent(query)}&type=track&limit=1`);
  const track = data?.tracks?.items?.[0];
  if (!track) return null;
  return {
    uri: track.uri,
    name: track.name,
    artists: (track.artists ?? []).map((artist) => artist.name)
  };
}

export async function playSpotifyUri(uri) {
  await userApi('/me/player/play', { method: 'PUT', body: { uris: [uri] } });
}
