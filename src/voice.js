import {
  AudioPlayerStatus,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel
} from '@discordjs/voice';
import { logError, logInfo } from './redact.js';

const defaultDeps = {
  joinVoiceChannel,
  entersState,
  createAudioPlayer,
  createAudioResource,
  readyTimeoutMs: 20_000
};

export function createVoiceManager(deps = defaultDeps) {
  const states = new Map();

  function getState(guildId) {
    let state = states.get(guildId);
    if (!state) {
      state = {
        connection: null,
        player: null,
        resource: null,
        stream: null,
        connectionStatus: VoiceConnectionStatus.Destroyed,
        volume: null
      };
      states.set(guildId, state);
    }
    return state;
  }

  function ensurePlayer(guildId, state) {
    if (state.player) return state.player;
    const player = deps.createAudioPlayer();
    player.on('error', (error) => {
      logError(`[voice:${guildId}] audio player error:`, error.message);
    });
    player.on('stateChange', (oldState, newState) => {
      logInfo(`[voice:${guildId}] player ${oldState.status} -> ${newState.status}`);
    });
    state.player = player;
    return player;
  }

  function stopPlayback(state) {
    try {
      state.player?.stop(true);
    } catch {
      // player already idle
    }
    state.resource = null;
    state.stream = null;
  }

  async function joinChannel(guild, voiceChannel = null) {
    const state = getState(guild.id);
    if (state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      if (!voiceChannel || state.connection.joinConfig.channelId === voiceChannel.id) {
        if (state.connection.state.status !== VoiceConnectionStatus.Ready) {
          await deps.entersState(state.connection, VoiceConnectionStatus.Ready, deps.readyTimeoutMs);
        }
        ensurePlayer(guild.id, state);
        return state;
      }
      try {
        state.connection.destroy();
      } catch {
        // already destroyed
      }
      state.connection = null;
    }
    if (!voiceChannel) {
      throw new Error('Join a voice channel first (or run /join).');
    }

    const connection = deps.joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      debug: Boolean(process.env.DEBUG_VOICE)
    });
    state.connection = connection;
    state.connectionStatus = connection.state.status;
    connection.subscribe(ensurePlayer(guild.id, state));
    if (process.env.DEBUG_VOICE) {
      connection.on('debug', (message) => logInfo(`[voicedebug:${guild.id}] ${message}`));
    }
    connection.on('stateChange', (oldState, newState) => {
      state.connectionStatus = newState.status;
      logInfo(`[voice:${guild.id}] connection ${oldState.status} -> ${newState.status}`);
    });
    connection.on('error', (error) => {
      logError(`[voice:${guild.id}] connection error:`, error.message);
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      void (async () => {
        try {
          await Promise.race([
            deps.entersState(connection, VoiceConnectionStatus.Signalling, 5000),
            deps.entersState(connection, VoiceConnectionStatus.Connecting, 5000)
          ]);
        } catch {
          try {
            connection.destroy();
          } catch {
            // ignore
          }
          if (state.connection === connection) {
            state.connection = null;
            state.connectionStatus = VoiceConnectionStatus.Destroyed;
            stopPlayback(state);
          }
        }
      })();
    });

    await deps.entersState(connection, VoiceConnectionStatus.Ready, deps.readyTimeoutMs);
    state.connectionStatus = VoiceConnectionStatus.Ready;
    return state;
  }

  function playStream(guildId, stream) {
    const state = states.get(guildId);
    if (!state?.connection || state.connection.state.status === VoiceConnectionStatus.Destroyed) {
      throw new Error('Not connected to a voice channel.');
    }
    stopPlayback(state);
    const resource = deps.createAudioResource(stream, {
      inputType: StreamType.Raw,
      inlineVolume: false
    });
    state.resource = resource;
    state.stream = stream;
    ensurePlayer(guildId, state).play(resource);
    return state;
  }

  function leave(guildId) {
    const state = states.get(guildId);
    if (!state) return false;
    stopPlayback(state);
    try {
      state.connection?.destroy();
    } catch {
      // already destroyed
    }
    states.delete(guildId);
    return true;
  }

  function getStatus(guildId) {
    const state = states.get(guildId);
    if (!state) {
      return {
        connected: false,
        connectionStatus: VoiceConnectionStatus.Destroyed,
        playing: false
      };
    }
    const connectionStatus = state.connection?.state.status ?? VoiceConnectionStatus.Destroyed;
    return {
      connected: Boolean(state.connection && connectionStatus !== VoiceConnectionStatus.Destroyed),
      connectionStatus,
      playing: state.player?.state.status === AudioPlayerStatus.Playing
    };
  }

  function leaveAll() {
    for (const guildId of [...states.keys()]) leave(guildId);
  }

  return { joinChannel, playStream, leave, leaveAll, getStatus, states };
}

const manager = createVoiceManager();

export const joinChannel = (...args) => manager.joinChannel(...args);
export const playStream = (...args) => manager.playStream(...args);
export const leave = (...args) => manager.leave(...args);
export const leaveAll = (...args) => manager.leaveAll(...args);
export const getStatus = (...args) => manager.getStatus(...args);
