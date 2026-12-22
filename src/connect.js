import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { killProcess } from './audio.js';
import { logError, logInfo, logWarn, redactSecrets } from './redact.js';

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
    'flac_enabled: true',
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

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (response.status === 204) return { status: 204, data: null };
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: response.status, data, ok: response.ok };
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
  }

  apiBase() {
    return `http://127.0.0.1:${this.cfg.librespotApiPort}`;
  }

  writeConfig() {
    mkdirSync(this.cfg.librespotConfigDir, { recursive: true, mode: 0o700 });
    const configPath = path.join(this.cfg.librespotConfigDir, 'config.yml');
    writeFileSync(
      configPath,
      buildGoLibrespotConfig({
        deviceName: this.cfg.deviceName,
        apiPort: this.cfg.librespotApiPort,
        bitrate: this.cfg.bitrate
      }),
      { mode: 0o600 }
    );
  }

  start() {
    this.stopping = false;
    this.writeConfig();
    this.spawnChild();
  }

  spawnChild() {
    if (this.stopping) return;
    this.killChild();
    const child = spawn(this.cfg.librespotPath, ['--config_dir', this.cfg.librespotConfigDir], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.child = child;
    this.apiReady = false;
    logInfo(`[connect] starting go-librespot (${this.cfg.librespotPath})`);

    child.stdout.on('error', () => {});
    child.stderr.on('data', (chunk) => {
      const lines = String(chunk).split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        const prompt = parseAuthPrompt(line);
        if (prompt) {
          this.authPrompt = prompt;
          logWarn(`[connect] Spotify pairing required: open ${prompt.url} and enter code ${prompt.code}`);
        } else {
          logInfo(`[connect] ${redactSecrets(line)}`);
        }
      }
    });
    child.on('error', (error) => {
      logError('[connect] go-librespot failed to start:', error.message);
    });
    child.on('close', (code, signal) => {
      if (this.child === child) this.child = null;
      this.apiReady = false;
      this.emit('exit', { code, signal });
      if (this.stopping) return;
      this.restartAttempt += 1;
      const delay = Math.min(15000, 500 * 2 ** Math.min(this.restartAttempt, 5));
      logWarn(`[connect] go-librespot exited (code=${code ?? 'null'} signal=${signal ?? 'none'}); restarting in ${delay}ms`);
      this.restartTimer = setTimeout(() => this.spawnChild(), delay);
      this.restartTimer.unref?.();
    });
    this.emit('spawn', child);
    this.waitForApi().catch((error) => logWarn('[connect] API not ready yet:', error.message));
  }

  async waitForApi(timeoutMs = 15000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        await this.refreshStatus();
        this.apiReady = true;
        this.restartAttempt = 0;
        return true;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    throw new Error('go-librespot API did not become ready');
  }

  async refreshStatus() {
    const auth = await fetchJson(`${this.apiBase()}/auth/code`);
    if (auth.status === 200 && auth.data?.code) {
      this.authenticated = false;
      this.authPrompt = { code: auth.data.code, url: auth.data.url };
    }
    const status = await fetchJson(`${this.apiBase()}/status`);
    if (status.status === 204) {
      this.lastStatus = null;
      this.authenticated = auth.status === 204;
      return this.getStatus();
    }
    if (!status.ok && status.status !== 200) {
      throw new Error(`status HTTP ${status.status}`);
    }
    this.lastStatus = status.data;
    this.authenticated = Boolean(status.data?.username) || auth.status === 204;
    if (this.authenticated) this.authPrompt = null;
    return this.getStatus();
  }

  getStatus() {
    const track = this.lastStatus?.track;
    return {
      running: Boolean(this.child),
      apiReady: this.apiReady,
      authenticated: this.authenticated,
      authPrompt: this.authPrompt,
      deviceName: this.lastStatus?.device_name ?? this.cfg.deviceName,
      username: this.lastStatus?.username ?? null,
      paused: Boolean(this.lastStatus?.paused),
      stopped: this.lastStatus ? Boolean(this.lastStatus.stopped) : true,
      volume: this.lastStatus?.volume ?? null,
      track: track
        ? {
            name: track.name,
            artists: track.artist_names ?? [],
            album: track.album_name ?? null,
            uri: track.uri ?? null,
            positionMs: track.position ?? 0,
            durationMs: track.duration ?? 0
          }
        : null
    };
  }

  async playerCommand(pathname, body) {
    const response = await fetch(`${this.apiBase()}${pathname}`, {
      method: 'POST',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (!response.ok && response.status !== 204) {
      throw new Error(`Spotify Connect command failed (${pathname}): HTTP ${response.status}`);
    }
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
