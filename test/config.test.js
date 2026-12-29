import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, parseIdList, validateConfig } from '../src/config.js';

describe('parseIdList', () => {
  it('parses comma and whitespace separated Discord snowflakes', () => {
    assert.deepEqual(parseIdList('111, 222\n333'), ['111', '222', '333']);
  });

  it('returns an empty list for missing values', () => {
    assert.deepEqual(parseIdList(undefined), []);
    assert.deepEqual(parseIdList(''), []);
  });
});

describe('loadConfig', () => {
  it('reads Discord, allowlists, and Connect settings from env', () => {
    const cfg = loadConfig({
      DISCORD_TOKEN: 'token',
      GUILD_ID: 'guild',
      ALLOWED_USER_IDS: '1,2',
      ALLOWED_ROLE_IDS: '9',
      VOLUME: '0.5',
      SPOTIFY_DEVICE_NAME: 'SolSpotify',
      SPOTIFY_DESKTOP_DIR: '/var/lib/solspotify/spotify-desktop',
      PULSE_SERVER: 'unix:/run/spotify-headless/native',
      PULSE_MONITOR_SOURCE: 'solspotify_sink.monitor',
      LIBRESPOT_PATH: '/usr/local/bin/go-librespot',
      LIBRESPOT_CONFIG_DIR: '/var/lib/solspotify',
      LIBRESPOT_API_PORT: '3678',
      FFMPEG_PATH: '/usr/bin/ffmpeg'
    });
    assert.equal(cfg.discordToken, 'token');
    assert.equal(cfg.guildId, 'guild');
    assert.deepEqual(cfg.allowedUserIds, ['1', '2']);
    assert.deepEqual(cfg.allowedRoleIds, ['9']);
    assert.equal(cfg.volume, 0.5);
    assert.equal(cfg.deviceName, 'SolSpotify');
    assert.equal(cfg.spotifyDesktopDir, '/var/lib/solspotify/spotify-desktop');
    assert.equal(cfg.pulseServer, 'unix:/run/spotify-headless/native');
    assert.equal(cfg.pulseMonitorSource, 'solspotify_sink.monitor');
    assert.equal(cfg.librespotPath, '/usr/local/bin/go-librespot');
    assert.equal(cfg.librespotConfigDir, '/var/lib/solspotify');
    assert.equal(cfg.librespotApiPort, 3678);
    assert.equal(cfg.ffmpegPath, '/usr/bin/ffmpeg');
  });

  it('clamps volume and API port into safe ranges', () => {
    const cfg = loadConfig({ VOLUME: '4', LIBRESPOT_API_PORT: '80' });
    assert.equal(cfg.volume, 1);
    assert.equal(cfg.librespotApiPort, 1024);
  });
});

describe('validateConfig', () => {
  it('rejects a missing Discord token', () => {
    assert.throws(() => validateConfig(loadConfig({})), /DISCORD_TOKEN/);
  });

  it('accepts a token without Spotify Web API credentials', () => {
    const cfg = loadConfig({ DISCORD_TOKEN: 'abc' });
    assert.equal(validateConfig(cfg), cfg);
  });
});
