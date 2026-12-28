import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildGoLibrespotConfig,
  isLoggedIn,
  parseAuthPrompt,
  sessionBusAddress
} from '../src/connect.js';

describe('buildGoLibrespotConfig', () => {
  it('writes a headless pipe + device_auth config without zeroconf (legacy helper)', () => {
    const yaml = buildGoLibrespotConfig({
      deviceName: 'SolSpotify',
      apiPort: 3678,
      bitrate: 320
    });
    assert.match(yaml, /device_name: SolSpotify/);
    assert.match(yaml, /audio_backend: pipe/);
    assert.match(yaml, /audio_output_pipe: \/dev\/stdout/);
    assert.match(yaml, /type: device_auth/);
    assert.match(yaml, /zeroconf_enabled: false/);
    assert.match(yaml, /port: 3678/);
    assert.match(yaml, /bitrate: 320/);
    assert.equal(yaml.includes('password'), false);
  });
});

describe('parseAuthPrompt', () => {
  it('extracts the Spotify pair URL and code from go-librespot logs (legacy helper)', () => {
    const prompt = parseAuthPrompt(
      'to complete authentication visit https://spotify.com/pair?code=QWXM7D and, if prompted, enter code QWXM7D'
    );
    assert.equal(prompt.code, 'QWXM7D');
    assert.equal(prompt.url, 'https://spotify.com/pair?code=QWXM7D');
  });

  it('returns null for unrelated log lines', () => {
    assert.equal(parseAuthPrompt('api server listening on 127.0.0.1:3678'), null);
  });
});

describe('isLoggedIn', () => {
  it('detects autologin prefs under the desktop cache dir', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'solspotify-desktop-'));
    try {
      const prefsDir = path.join(root, 'cache', 'spotify');
      mkdirSync(prefsDir, { recursive: true });
      writeFileSync(path.join(prefsDir, 'prefs'), 'autologin.username=demo\n', 'utf8');
      assert.equal(isLoggedIn(root), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns false when prefs are missing', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'solspotify-desktop-'));
    try {
      assert.equal(isLoggedIn(root), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('sessionBusAddress', () => {
  it('returns a unix path string', () => {
    const address = sessionBusAddress();
    assert.match(address, /^unix:/);
  });
});
