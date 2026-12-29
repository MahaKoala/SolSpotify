import { spawn, execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { killProcess } from './audio.js';
import { logError, logInfo, logWarn, redactSecrets } from './redact.js';

// ---------------------------------------------------------------------------
// Desktop-client backend (official Spotify Linux client, headless).
// Audio: PulseAudio monitor of solspotify_sink -> parec -> 44.1 kHz stereo s16le
//        (the format src/audio.js feeds into ffmpeg).
// Control/status: MPRIS (org.mpris.MediaPlayer2.spotify) via playerctl / dbus-send
//        on the bot user's session D-Bus started by spotify-headless.service.
//
// go-librespot is no longer used for playback: Spotify retired the legacy AES
// audio-key path (go-librespot#279). buildGoLibrespotConfig / parseAuthPrompt
// remain as small helpers for older docs/tests only.
// ---------------------------------------------------------------------------

export const SPOTIFY_DESKTOP_DIR =
  process.env.SPOTIFY_DESKTOP_DIR ??
  config.spotifyDesktopDir ??
  path.join(path.dirname(config.librespotConfigDir), 'spotify-desktop');
export const PULSE_MONITOR = process.env.PULSE_MONITOR_SOURCE ?? config.pulseMonitorSource ?? 'solspotify_sink.monitor';
export const PULSE_SERVER = process.env.PULSE_SERVER ?? config.pulseServer ?? 'unix:/run/spotify-headless/native';
const CAPTURE_RATE = 44100; // matches SPOTIFY_SAMPLE_RATE in audio.js
const MPRIS_PLAYER = 'spotify';

export function sessionBusAddress() {
  try {
    const file = path.join(SPOTIFY_DESKTOP_DIR, 'dbus-address');
    if (existsSync(file)) {
      const value = readFileSync(file, 'utf8').trim();
      if (value) return value;
    }
  } catch {
    // fall through
  }
  return process.env.SPOTIFY_DBUS_ADDRESS ?? 'unix:path=/run/spotify-headless/bus';
}

function childEnv() {
  return {
    ...process.env,
    PULSE_SERVER,
    DBUS_SESSION_BUS_ADDRESS: sessionBusAddress()
  };
}

function run(command, args, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { env: childEnv(), timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        const message = String(stderr || error.message || '').trim();
        reject(new Error(message || `${command} failed`));
        return;
      }
      resolve(String(stdout).trim());
    });
  });
}

/** @deprecated go-librespot AES audio keys are broken; kept for legacy tests/helpers. */
export function buildGoLibrespotConfig({
  deviceName = 'SolSpotify',
  apiPort = 3678,
  bitrate = 320
} = {}) {
  return [
    'log_level: info',
    `device_name: ${deviceName}`,
    'device_type: speaker',
    'audio_backend: pipe',
    'audio_output_pipe: /dev/stdout',
    'audio_output_pipe_format: s16le',
    `bitrate: ${bitrate}`,
    'flac_enabled: false',
    'external_volume: false',
    'zeroconf_enabled: false',
    'credentials:',
    '  type: device_auth',
    'server:',
    '  enabled: true',
    '  address: localhost',
    `  port: ${apiPort}`,
    ''
  ].join('\n');
}

/** @deprecated Pairing is now a one-time desktop sign-in via noVNC. */
export function parseAuthPrompt(line) {
  const text = String(line ?? '');
  const urlMatch = text.match(/https:\/\/spotify\.com\/pair\?code=([A-Za-z0-9]+)/i);
  const codeMatch = text.match(/\benter code ([A-Za-z0-9]+)/i);
  const code = urlMatch?.[1] ?? codeMatch?.[1] ?? null;
  if (!code) return null;
  return {
    code,
    url: urlMatch ? urlMatch[0] : `https://spotify.com/pair?code=${code}`
  };
}

export function isLoggedIn(desktopDir = SPOTIFY_DESKTOP_DIR) {
  // The desktop client stores autologin credentials in prefs once signed in.
  const candidates = [
    path.join(desktopDir, 'cache', 'spotify', 'prefs'),
    path.join(desktopDir, 'config', 'spotify', 'prefs')
  ];
  for (const file of candidates) {
    try {
      if (existsSync(file) && /autologin\.(blob|saved_credentials|username)=/.test(readFileSync(file, 'utf8'))) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

const PLAYER_COMMANDS = {
  '/player/pause': 'Pause',
  '/player/resume': 'Play',
  '/player/play': 'Play',
  '/player/playpause': 'PlayPause',
  '/player/next': 'Next',
  '/player/prev': 'Previous'
};

// Call MPRIS directly over D-Bus. playerctl refuses Play/Pause/Next while Spotify
// reports CanPlay=false (e.g. before sign-in), whereas the D-Bus call itself succeeds.
async function mprisCall(method) {
  await run('dbus-send', [
    '--session',
    '--print-reply',
    '--dest=org.mpris.MediaPlayer2.spotify',
    '/org/mpris/MediaPlayer2',
    `org.mpris.MediaPlayer2.Player.${method}`
  ]);
}

export class ConnectSupervisor extends EventEmitter {
  constructor(cfg = config) {
    super();
    this.cfg = cfg;
    this.child = null;
    this.stopping = false;
    this.restartTimer = null;
    this.restartAttempt = 0;
    this.authPrompt = null;
    this.lastStatus = null;
    this.authenticated = false;
    this.apiReady = false;
    this.clientRunning = false;
  }

  start() {
    this.stopping = false;
    this.spawnChild();
  }

  spawnChild() {
    if (this.stopping) return;
    this.killChild();
    const child = spawn(
      process.env.PAREC_PATH ?? 'parec',
      [
        '--device',
        PULSE_MONITOR,
        '--format=s16le',
        `--rate=${CAPTURE_RATE}`,
        '--channels=2',
        '--raw',
        '--latency-msec=30',
        '--client-name=discord-spotify-bot',
        '--stream-name=solspotify-discord'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() }
    );
    this.child = child;
    this.apiReady = false;
    logInfo(
      `[connect] capturing Spotify desktop audio from PulseAudio ${PULSE_MONITOR} (parec, ${CAPTURE_RATE} Hz stereo s16le)`
    );

    child.stderr.on('data', (chunk) => {
      const lines = String(chunk).split(/\r?\n/).filter(Boolean);
      for (const line of lines) logWarn(`[connect] parec: ${redactSecrets(line)}`);
    });
    child.on('error', (error) => {
      logError('[connect] parec failed to start:', error.message);
    });
    child.on('close', (code, signal) => {
      if (this.child === child) this.child = null;
      this.apiReady = false;
      this.emit('exit', { code, signal });
      if (this.stopping) return;
      this.restartAttempt += 1;
      const delay = Math.min(15000, 500 * 2 ** Math.min(this.restartAttempt, 5));
      logWarn(
        `[connect] audio capture exited (code=${code ?? 'null'} signal=${signal ?? 'none'}); restarting in ${delay}ms`
      );
      this.restartTimer = setTimeout(() => this.spawnChild(), delay);
      this.restartTimer.unref?.();
    });
    this.emit('spawn', child);
    this.waitForApi().catch((error) => logWarn('[connect] Spotify desktop not ready yet:', error.message));
  }

  async waitForApi(timeoutMs = 15000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        await this.refreshStatus();
        if (this.apiReady) {
          this.restartAttempt = 0;
          return true;
        }
      } catch {
        // retry
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('Spotify desktop client (MPRIS) / audio capture did not become ready');
  }

  async refreshStatus() {
    let status = null;
    let metadata = null;
    try {
      status = await run('playerctl', ['-p', MPRIS_PLAYER, 'status']);
      this.clientRunning = true;
    } catch (error) {
      this.clientRunning = false;
      status = null;
      if (!this.child) throw error;
    }
    if (this.clientRunning) {
      try {
        metadata = await run('playerctl', [
          '-p',
          MPRIS_PLAYER,
          'metadata',
          '--format',
          '{{title}}\t{{artist}}\t{{album}}\t{{mpris:length}}\t{{position}}\t{{xesam:url}}'
        ]);
      } catch {
        metadata = null;
      }
    }
    this.authenticated = isLoggedIn();
    const parts = metadata ? metadata.split('\t') : [];
    const hasTrack = Boolean(parts[0]);
    this.lastStatus = {
      playback: status,
      track: hasTrack
        ? {
            name: parts[0],
            artists: parts[1] ? parts[1].split(/,\s*/) : [],
            album: parts[2] || null,
            uri: parts[5] || null,
            positionMs: Math.round(Number(parts[4] ?? 0) / 1000),
            durationMs: Math.round(Number(parts[3] ?? 0) / 1000)
          }
        : null
    };
    this.apiReady = Boolean(this.child) && this.clientRunning;
    return this.getStatus();
  }

  getStatus() {
    const playback = this.lastStatus?.playback ?? null;
    return {
      running: Boolean(this.child) && this.clientRunning,
      apiReady: this.apiReady,
      authenticated: this.authenticated,
      authPrompt: null,
      deviceName: this.cfg.deviceName,
      username: null,
      paused: playback !== 'Playing',
      stopped: playback !== 'Playing' && playback !== 'Paused',
      volume: null,
      track: this.lastStatus?.track ?? null
    };
  }

  async playerCommand(pathname, body) {
    if (pathname === '/player/volume' || pathname.startsWith('/player/set_volume')) {
      throw new Error('Use /volume to change the Discord playback volume.');
    }
    const action = PLAYER_COMMANDS[pathname];
    if (!action) throw new Error(`Unsupported Spotify command: ${pathname}`);
    if (!isLoggedIn()) {
      throw new Error(
        'Spotify desktop is not signed in yet. Sign in once via the noVNC page (see README), then try again.'
      );
    }
    try {
      await mprisCall(action);
    } catch (error) {
      throw new Error(`Spotify desktop command failed (${action}): ${error.message}`);
    }
    void body;
  }

  killChild() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    this.child = null;
    if (!child) return;
    killProcess(child, 'SIGTERM');
    setTimeout(() => killProcess(child, 'SIGKILL'), 2000).unref?.();
  }

  stop() {
    this.stopping = true;
    this.killChild();
  }
}

export const connectSupervisor = new ConnectSupervisor();
