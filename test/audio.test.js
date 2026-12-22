import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { FRAME_BYTES, SilenceFillStream, killProcess, spawnFfmpegResampler } from '../src/audio.js';

describe('SilenceFillStream', () => {
  it('emits 20ms stereo silence frames when the source is idle', async () => {
    const source = new PassThrough();
    const fill = new SilenceFillStream(source, { idleMs: 30, frameMs: 20 });
    const chunks = [];
    fill.on('data', (chunk) => chunks.push(chunk));
    await new Promise((resolve) => setTimeout(resolve, 90));
    fill.stop();
    source.end();
    assert.ok(chunks.length >= 2);
    assert.equal(chunks[0].length, FRAME_BYTES);
    assert.equal(chunks[0].every((byte) => byte === 0), true);
  });

  it('forwards PCM from the source and stops filling while data is flowing', async () => {
    const source = new PassThrough();
    const fill = new SilenceFillStream(source, { idleMs: 40, frameMs: 20 });
    const chunks = [];
    fill.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    const pcm = Buffer.alloc(FRAME_BYTES, 7);
    source.write(pcm);
    await new Promise((resolve) => setTimeout(resolve, 20));
    fill.stop();
    source.end();
    assert.ok(chunks.some((chunk) => chunk.equals(pcm)));
  });
});

describe('ffmpeg resampler', () => {
  it('converts 44.1 kHz stereo PCM into 48 kHz stereo PCM and exits cleanly', async () => {
    const input = new PassThrough();
    const ffmpeg = spawnFfmpegResampler({ input });
    let bytes = 0;
    ffmpeg.stream.on('data', (chunk) => {
      bytes += chunk.length;
    });
    input.end(Buffer.alloc(44100 * 2 * 2 / 10));
    const code = await new Promise((resolve) => ffmpeg.process.on('close', resolve));
    assert.equal(code, 0);
    assert.equal(bytes, 19200);
  });
});

describe('killProcess', () => {
  it('sends SIGTERM and does not throw if the child is already gone', () => {
    const child = new EventEmitter();
    child.killed = false;
    child.exitCode = null;
    child.kill = (signal) => {
      child.killed = true;
      child.signal = signal;
      return true;
    };
    killProcess(child);
    assert.equal(child.signal, 'SIGTERM');
    killProcess(null);
    child.exitCode = 0;
    killProcess(child);
  });
});
