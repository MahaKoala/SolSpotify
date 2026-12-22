import { config, divaReady, spotifyReady } from './config.js';
import * as diva from './diva.js';
import { getPlayerState } from './spotify.js';
import { resolveTrack } from './ytdlp.js';
import * as voice from './voice.js';

const sessions = new Map();
let pollTimer = null;
let polling = false;

export function isSyncEnabled(guildId) {
  return sessions.has(guildId);
}

export function enableSync(guildId, channelId) {
  sessions.set(guildId, { channelId, lastTrackId: null, lastIsPlaying: null });
}

export function disableSync(guildId) {
  return sessions.delete(guildId);
}

export function startSyncLoop(client) {
  if (!spotifyReady) {
    console.log('[sync] Spotify credentials missing; /sync and /spotify are disabled.');
    return;
  }
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    poll(client).catch((error) => console.error('[sync] poll loop error:', error.message));
  }, config.spotifyPollMs);
  console.log(
    `[sync] Watching Spotify playback every ${config.spotifyPollMs} ms (backend: ${divaReady ? 'diva' : 'local'}).`
  );
}

async function poll(client) {
  if (polling || sessions.size === 0) return;
  polling = true;
  try {
    const state = await getPlayerState();
    for (const [guildId, session] of sessions) {
      try {
        await applyState(client, guildId, session, state);
      } catch (error) {
        console.error(`[sync:${guildId}]`, error.message);
      }
    }
  } catch (error) {
    console.error('[sync] Spotify poll failed:', error.message);
  } finally {
    polling = false;
  }
}

async function applyState(client, guildId, session, state) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) {
    sessions.delete(guildId);
    return;
  }
  const voiceChannel = session.channelId ? guild.channels.cache.get(session.channelId) ?? null : null;

  if (!state) {
    if (session.lastIsPlaying) {
      session.lastIsPlaying = false;
      await pausePlayback(guildId);
    }
    return;
  }

  const trackChanged = state.trackId !== session.lastTrackId;
  const playStateChanged = state.isPlaying !== session.lastIsPlaying;

  if (!trackChanged) {
    if (playStateChanged) {
      session.lastIsPlaying = state.isPlaying;
      if (state.isPlaying) {
        if (divaReady) {
          await diva.play(guildId);
        } else if (!voice.hasCurrent(guildId)) {
          try {
            await startSpotifyTrack(guild, voiceChannel, state);
          } catch (error) {
            session.lastIsPlaying = null;
            throw error;
          }
        } else {
          voice.resume(guildId);
        }
      } else {
        await pausePlayback(guildId);
      }
    }
    return;
  }

  session.lastTrackId = state.trackId;
  session.lastIsPlaying = state.isPlaying;

  if (!state.isPlaying) {
    await stopPlayback(guildId);
    return;
  }
  try {
    await startSpotifyTrack(guild, voiceChannel, state);
  } catch (error) {
    session.lastTrackId = null;
    throw error;
  }
}

async function pausePlayback(guildId) {
  if (divaReady) await diva.pause(guildId);
  else voice.pause(guildId);
}

async function stopPlayback(guildId) {
  if (divaReady) await diva.stop(guildId);
  else voice.stop(guildId);
}

async function startSpotifyTrack(guild, voiceChannel, state) {
  if (divaReady) {
    await diva.playNow(guild.id, diva.queryForSpotify(state));
    console.log(`[sync:${guild.id}] Asked Diva to play "${state.trackName}" (${state.artists.join(', ')})`);
    return;
  }

  const query = `${state.artists.join(' ')} - ${state.trackName}`;
  const resolved = await resolveTrack(query);
  const track = {
    ...resolved,
    title: state.trackName,
    requestedBy: 'Spotify',
    spotifyTrackId: state.trackId
  };
  await voice.replaceTrack(guild, voiceChannel, track);
  console.log(`[sync:${guild.id}] Playing "${state.trackName}" (${state.artists.join(', ')})`);
}
