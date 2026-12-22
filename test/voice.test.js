import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { VoiceConnectionStatus } from '@discordjs/voice';
import { createVoiceManager } from '../src/voice.js';

function fakeConnection() {
  const connection = new EventEmitter();
  connection.state = { status: VoiceConnectionStatus.Signalling };
  connection.joinConfig = { channelId: 'chan-1' };
  connection.destroyed = false;
  connection.subscribe = () => {};
  connection.destroy = () => {
    connection.destroyed = true;
    connection.state = { status: VoiceConnectionStatus.Destroyed };
  };
  connection.setStatus = (status) => {
    const oldState = connection.state;
    connection.state = { status };
    connection.emit('stateChange', oldState, connection.state);
  };
  return connection;
}

describe('voice manager', () => {
  it('moves from joining to ready after the connection reports Ready', async () => {
    const connection = fakeConnection();
    const manager = createVoiceManager({
      joinVoiceChannel: () => connection,
      entersState: async (conn, status) => {
        conn.setStatus(status);
        return conn;
      },
      createAudioPlayer: () => {
        const player = new EventEmitter();
        player.state = { status: 'idle' };
        player.play = () => {};
        player.stop = () => {};
        player.pause = () => {};
        player.unpause = () => {};
        return player;
      },
      createAudioResource: (stream) => ({ stream }),
      readyTimeoutMs: 1000
    });

    const guild = { id: 'guild-1', voiceAdapterCreator: {} };
    const channel = { id: 'chan-1' };
    const joined = manager.joinChannel(guild, channel);
    connection.setStatus(VoiceConnectionStatus.Ready);
    await joined;
    const status = manager.getStatus('guild-1');
    assert.equal(status.connected, true);
    assert.equal(status.connectionStatus, VoiceConnectionStatus.Ready);
  });

  it('destroys the player and connection on leave', async () => {
    const connection = fakeConnection();
    let playerStopped = false;
    const manager = createVoiceManager({
      joinVoiceChannel: () => connection,
      entersState: async (conn, status) => {
        conn.setStatus(status);
        return conn;
      },
      createAudioPlayer: () => {
        const player = new EventEmitter();
        player.state = { status: 'idle' };
        player.play = () => {};
        player.stop = () => {
          playerStopped = true;
        };
        player.pause = () => {};
        player.unpause = () => {};
        return player;
      },
      createAudioResource: (stream) => ({ stream }),
      readyTimeoutMs: 1000
    });

    await manager.joinChannel({ id: 'guild-1', voiceAdapterCreator: {} }, { id: 'chan-1' });
    assert.equal(manager.leave('guild-1'), true);
    assert.equal(connection.destroyed, true);
    assert.equal(playerStopped, true);
    assert.equal(manager.getStatus('guild-1').connected, false);
  });
});
