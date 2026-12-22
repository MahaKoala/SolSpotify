import { spawn } from 'node:child_process';
import { config } from './config.js';
import { getTrack } from './spotify.js';

const SPOTIFY_TRACK_URL = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([A-Za-z0-9]+)/i;
const SPOTIFY_TRACK_URI = /^spotify:track:([A-Za-z0-9]+)$/i;

export function parseSpotifyTrackId(input) {
  const text = input.trim();
  const match = SPOTIFY_TRACK_URL.exec(text) ?? SPOTIFY_TRACK_URI.exec(text);
  return match ? match[1] : null;
}

function baseArgs() {
  const args = ['--no-warnings', '--no-progress', '--no-playlist'];
  if (config.ytdlpJsRuntime && config.ytdlpJsRuntime !== 'none') {
    args.push('--js-runtimes', config.ytdlpJsRuntime);
  }
  args.push(...config.ytdlpExtraArgs);
  return args;
}

function runJson(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.ytdlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 16_000) stderr += chunk;
    });
    child.on('error', (error) => {
      reject(new Error(`Could not run yt-dlp (${config.ytdlpPath}): ${error.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        const tail = stderr.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
        reject(new Error(tail || `yt-dlp exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(new Error(`Could not parse yt-dlp output: ${error.message}`));
      }
    });
  });
}

export async function resolveTrack(input) {
  let query = input.trim();
  if (!query) throw new Error('Give me a song name, a YouTube URL, or a Spotify track link.');

  const spotifyTrackId = parseSpotifyTrackId(query);
  if (spotifyTrackId) {
    const track = await getTrack(spotifyTrackId);
    query = `${track.artists.join(' ')} - ${track.name}`;
  }

  const isUrl = /^https?:\/\//i.test(query);
  const target = isUrl ? query : `ytsearch1:${query}`;
  const attempts = isUrl ? 2 : 4;
  let entry = null;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const info = await runJson([...baseArgs(), '--dump-single-json', target]);
      entry = Array.isArray(info.entries) ? info.entries.find(Boolean) : info;
      if (entry) break;
      lastError = new Error(`No YouTube result for: ${query}`);
    } catch (error) {
      lastError = error;
      entry = null;
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  if (!entry) throw lastError ?? new Error(`No YouTube result for: ${query}`);

  return {
    title: entry.title ?? 'Unknown title',
    url: entry.webpage_url ?? `https://www.youtube.com/watch?v=${entry.id}`,
    durationSeconds: typeof entry.duration === 'number' ? entry.duration : null,
    spotifyTrackId: spotifyTrackId ?? null
  };
}

export function spawnAudioStream(url) {
  const ytdlp = spawn(config.ytdlpPath, [...baseArgs(), '-f', 'bestaudio/best', '-o', '-', url], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const ffmpeg = spawn(
    config.ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-vn',
      '-filter:a',
      `volume=${config.volume}`,
      '-ac',
      '2',
      '-ar',
      '48000',
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-f',
      'ogg',
      'pipe:1'
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );

  let ytdlpErr = '';
  let ffmpegErr = '';
  ytdlp.stderr.on('data', (chunk) => {
    if (ytdlpErr.length < 8000) ytdlpErr += chunk;
  });
  ffmpeg.stderr.on('data', (chunk) => {
    if (ffmpegErr.length < 8000) ffmpegErr += chunk;
  });
  ytdlp.stdout.on('error', () => {});
  ffmpeg.stdin.on('error', () => {});
  ffmpeg.stdout.on('error', () => {});
  ytdlp.on('error', (error) => {
    console.error('[audio] yt-dlp failed to start:', error.message);
    ffmpeg.stdin.destroy();
  });
  ffmpeg.on('error', (error) => {
    console.error('[audio] ffmpeg failed to start:', error.message);
  });
  ytdlp.stdout.pipe(ffmpeg.stdin);

  return {
    stream: ffmpeg.stdout,
    kill() {
      for (const child of [ytdlp, ffmpeg]) {
        try {
          child.kill('SIGKILL');
        } catch {
          // already gone
        }
      }
    },
    stderr() {
      return { ytdlp: ytdlpErr.trim(), ffmpeg: ffmpegErr.trim() };
    }
  };
}
