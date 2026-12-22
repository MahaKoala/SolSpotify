import {
  AudioPlayerStatus,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel
} from '@discordjs/voice';
import { config } from './config.js';
import { spawnAudioStream } from './ytdlp.js';

const states = new Map();

function getState(guildId) {
  let state = states.get(guildId);
  if (!state) {
    state = { connection: null, player: null, queue: [], current: null, audio: null };
    states.set(guildId, state);
  }
  return state;
}

function killAudio(state) {
  if (state.audio) {
    state.audio.kill();
    state.audio = null;
  }
}

function ensurePlayer(guildId, state) {
  if (state.player) return state.player;
  const player = createAudioPlayer();
  player.on('error', (error) => {
    console.error(`[voice:${guildId}] audio player error:`, error.message);
  });
  player.on('stateChange', (oldState, newState) => {
    console.log(`[voice:${guildId}] player ${oldState.status} -> ${newState.status}`);
    if (newState.status === AudioPlayerStatus.Idle && oldState.status !== AudioPlayerStatus.Idle) {
      handleIdle(guildId, state);
    }
  });
  state.player = player;
  return player;
}

function handleIdle(guildId, state) {
  if (!state.current) return;
  state.current = null;
  killAudio(state);
  playNext(guildId).catch((error) => {
    console.error(`[voice:${guildId}] failed to advance queue:`, error.message);
  });
}

async function playNext(guildId) {
  const state = getState(guildId);
  killAudio(state);
  const next = state.queue.shift();
  if (!next) {
    state.current = null;
    return;
  }
  state.current = next;
  try {
    const audio = spawnAudioStream(next.url);
    state.audio = audio;
    const resource = createAudioResource(audio.stream, {
      inputType: StreamType.OggOpus ?? 'ogg/opus',
      metadata: next
    });
    let streamBytes = 0;
    audio.stream.on('data', (chunk) => {
      if (streamBytes === 0) console.log(`[voice:${guildId}] audio stream started for "${next.title}"`);
      streamBytes += chunk.length;
    });
    audio.stream.on('end', () => {
      console.log(`[voice:${guildId}] audio stream ended after ${streamBytes} bytes`, audio.stderr());
    });
    audio.stream.on('error', (error) => {
      console.log(`[voice:${guildId}] audio stream error:`, error.message);
    });
    ensurePlayer(guildId, state).play(resource);
  } catch (error) {
    console.error(`[voice:${guildId}] could not start "${next.title}":`, error.message);
    state.current = null;
    killAudio(state);
    if (state.queue.length > 0) await playNext(guildId);
  }
}

export async function joinChannel(guild, voiceChannel = null) {
  const state = getState(guild.id);
  if (state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
    if (!voiceChannel || state.connection.joinConfig.channelId === voiceChannel.id) {
      ensurePlayer(guild.id, state);
      return state;
    }
    state.connection.destroy();
    state.connection = null;
  }
  if (!voiceChannel) {
    throw new Error('Join a voice channel first (or run /join).');
  }

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
    debug: Boolean(process.env.DEBUG_VOICE)
  });
  state.connection = connection;
  connection.subscribe(ensurePlayer(guild.id, state));
  if (process.env.DEBUG_VOICE) {
    connection.on('debug', (message) => console.log(`[voicedebug:${guild.id}] ${message}`));
  }
  connection.on('stateChange', (oldState, newState) => {
    console.log(`[voice:${guild.id}] connection ${oldState.status} -> ${newState.status}`);
  });
  connection.on('error', (error) => {
    console.error(`[voice:${guild.id}] connection error:`, error.message);
  });
  connection.on(VoiceConnectionStatus.Disconnected, () => {
    void (async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000)
        ]);
      } catch {
        connection.destroy();
        if (state.connection === connection) {
          state.connection = null;
          state.queue.length = 0;
          state.current = null;
          killAudio(state);
          try {
            state.player?.stop(true);
          } catch {
            // player already idle
          }
        }
      }
    })();
  });
  return state;
}

export async function playTrack(guild, voiceChannel, track) {
  const state = await joinChannel(guild, voiceChannel);
  state.queue.push(track);
  if (!state.current) {
    await playNext(guild.id);
    return { started: true };
  }
  return { started: false };
}

export async function replaceTrack(guild, voiceChannel, track) {
  const state = await joinChannel(guild, voiceChannel);
  state.queue.length = 0;
  state.current = null;
  killAudio(state);
  try {
    state.player?.stop(true);
  } catch {
    // player already idle
  }
  state.queue.push(track);
  await playNext(guild.id);
  return state;
}

export function pause(guildId) {
  const state = states.get(guildId);
  if (!state?.current || !state.player) return false;
  if (state.player.state.status === AudioPlayerStatus.Playing) {
    state.player.pause();
    return true;
  }
  return false;
}

export function resume(guildId) {
  const state = states.get(guildId);
  if (!state?.current || !state.player) return false;
  if (state.player.state.status === AudioPlayerStatus.Paused) {
    state.player.unpause();
    return true;
  }
  return false;
}

export function skip(guildId) {
  const state = states.get(guildId);
  if (!state?.current || !state.player) return false;
  state.player.stop(true);
  return true;
}

export function stop(guildId) {
  const state = states.get(guildId);
  if (!state) return false;
  const hadSomething = Boolean(state.current) || state.queue.length > 0;
  state.queue.length = 0;
  state.current = null;
  killAudio(state);
  try {
    state.player?.stop(true);
  } catch {
    // player already idle
  }
  return hadSomething;
}

export function leave(guildId) {
  const state = states.get(guildId);
  if (!state) return false;
  state.queue.length = 0;
  state.current = null;
  killAudio(state);
  try {
    state.player?.stop(true);
  } catch {
    // player already idle
  }
  try {
    state.connection?.destroy();
  } catch {
    // already destroyed
  }
  states.delete(guildId);
  return true;
}

export function hasCurrent(guildId) {
  const state = states.get(guildId);
  return Boolean(state?.current);
}

export function getStatus(guildId) {
  const state = states.get(guildId);
  if (!state) return { connected: false, current: null, queue: [], paused: false };
  return {
    connected: Boolean(state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed),
    current: state.current,
    queue: [...state.queue],
    paused: state.player?.state.status === AudioPlayerStatus.Paused
  };
}
