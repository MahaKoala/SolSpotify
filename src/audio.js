import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { config } from './config.js';
import { logError, logInfo } from './redact.js';

export const DISCORD_SAMPLE_RATE = 48000;
export const DISCORD_CHANNELS = 2;
export const FRAME_MS = 20;
export const FRAME_BYTES = (DISCORD_SAMPLE_RATE * DISCORD_CHANNELS * 2 * FRAME_MS) / 1000;
export const SPOTIFY_SAMPLE_RATE = 44100;

export function killProcess(child, signal = 'SIGTERM') {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}

export class SilenceFillStream extends Readable {
  constructor(source, { idleMs = 60, frameMs = FRAME_MS } = {}) {
    super();
    this.source = source;
    this.idleMs = idleMs;
    this.silence = Buffer.alloc(FRAME_BYTES);
    this.lastDataAt = Date.now();
    this.stopped = false;
    this.onSourceData = (chunk) => {
      this.lastDataAt = Date.now();
      if (!this.stopped) this.push(chunk);
    };
    this.onSourceEnd = () => {
      this.lastDataAt = 0;
    };
    this.onSourceError = (error) => {
      if (!this.stopped) this.destroy(error);
    };
    source.on('data', this.onSourceData);
    source.on('end', this.onSourceEnd);
    source.on('error', this.onSourceError);
    this.timer = setInterval(() => this.maybeFill(), frameMs);
    this.timer.unref?.();
  }

  maybeFill() {
    if (this.stopped) return;
    if (Date.now() - this.lastDataAt >= this.idleMs) {
      this.push(Buffer.from(this.silence));
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    this.source.off('data', this.onSourceData);
    this.source.off('end', this.onSourceEnd);
    this.source.off('error', this.onSourceError);
    this.push(null);
  }

  _read() {}

  _destroy(error, callback) {
    this.stop();
    callback(error);
  }
}

export function applyVolume(chunk, volume) {
  if (volume === 1) return chunk;
  const out = Buffer.allocUnsafe(chunk.length);
  for (let offset = 0; offset + 1 < chunk.length; offset += 2) {
    const sample = chunk.readInt16LE(offset);
    const scaled = Math.max(-32768, Math.min(32767, Math.round(sample * volume)));
    out.writeInt16LE(scaled, offset);
  }
  if (chunk.length % 2 === 1) out[chunk.length - 1] = chunk[chunk.length - 1];
  return out;
}

export class VolumeTransform extends Readable {
  constructor(source, getVolume) {
    super();
    this.source = source;
    this.getVolume = getVolume;
    source.on('data', (chunk) => this.push(applyVolume(chunk, this.getVolume())));
    source.on('end', () => this.push(null));
    source.on('error', (error) => this.destroy(error));
  }

  _read() {}
}

export function spawnFfmpegResampler({ ffmpegPath = config.ffmpegPath, input } = {}) {
  const ffmpeg = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      's16le',
      '-ar',
      String(SPOTIFY_SAMPLE_RATE),
      '-ac',
      '2',
      '-i',
      'pipe:0',
      '-ac',
      '2',
      '-ar',
      String(DISCORD_SAMPLE_RATE),
      '-f',
      's16le',
      'pipe:1'
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );

  let stderr = '';
  ffmpeg.stderr.on('data', (chunk) => {
    if (stderr.length < 8000) stderr += chunk;
  });
  ffmpeg.stdin.on('error', () => {});
  ffmpeg.stdout.on('error', () => {});
  ffmpeg.on('error', (error) => {
    logError('[audio] ffmpeg failed to start:', error.message);
  });
  if (input) input.pipe(ffmpeg.stdin);

  return {
    process: ffmpeg,
    stream: ffmpeg.stdout,
    stderr() {
      return stderr.trim();
    },
    kill() {
      try {
        ffmpeg.stdin.end();
      } catch {
        // ignore
      }
      killProcess(ffmpeg, 'SIGTERM');
      setTimeout(() => killProcess(ffmpeg, 'SIGKILL'), 1500).unref?.();
    }
  };
}

export class AudioPipeline {
  constructor({ ffmpegPath = config.ffmpegPath, getVolume = () => config.volume } = {}) {
    this.ffmpegPath = ffmpegPath;
    this.getVolume = getVolume;
    this.ffmpeg = null;
    this.fill = null;
    this.input = null;
    this.generation = 0;
  }

  attach(pcmStream) {
    this.stop({ keepGeneration: true });
    const generation = ++this.generation;
    this.input = pcmStream;
    this.ffmpeg = spawnFfmpegResampler({ ffmpegPath: this.ffmpegPath, input: pcmStream });
    const volumeStream = new VolumeTransform(this.ffmpeg.stream, this.getVolume);
    this.fill = new SilenceFillStream(volumeStream);
    this.ffmpeg.process.on('close', (code) => {
      if (this.generation !== generation) return;
      if (code && code !== 0) {
        logError(`[audio] ffmpeg exited with code ${code}: ${this.ffmpeg?.stderr() ?? ''}`);
      }
    });
    logInfo('[audio] PCM pipeline attached (44.1 kHz -> 48 kHz stereo)');
    return this.fill;
  }

  stop({ keepGeneration = false } = {}) {
    if (!keepGeneration) this.generation += 1;
    this.fill?.stop();
    this.fill = null;
    if (this.input && typeof this.input.unpipe === 'function' && this.ffmpeg?.process?.stdin) {
      try {
        this.input.unpipe(this.ffmpeg.process.stdin);
      } catch {
        // ignore
      }
    }
    this.ffmpeg?.kill();
    this.ffmpeg = null;
    this.input = null;
  }
}
