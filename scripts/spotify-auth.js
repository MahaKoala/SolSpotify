import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { buildGoLibrespotConfig, parseAuthPrompt } from '../src/connect.js';
import { loadConfig } from '../src/config.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(rootDir, '.env') });
const cfg = loadConfig();

mkdirSync(cfg.librespotConfigDir, { recursive: true, mode: 0o700 });
writeFileSync(
  path.join(cfg.librespotConfigDir, 'config.yml'),
  buildGoLibrespotConfig({
    deviceName: cfg.deviceName,
    apiPort: cfg.librespotApiPort,
    bitrate: cfg.bitrate
  }),
  { mode: 0o600 }
);

console.log('Starting go-librespot device pairing for a headless VPS.');
console.log(`Device name: ${cfg.deviceName}`);
console.log(`Config dir: ${cfg.librespotConfigDir}`);
console.log('Open the Spotify pair URL printed below on your phone or computer. LAN discovery is not required.\n');

const child = spawn(cfg.librespotPath, ['--config_dir', cfg.librespotConfigDir], {
  stdio: ['ignore', 'ignore', 'pipe']
});

let paired = false;
const started = Date.now();

async function pollAuth() {
  try {
    const response = await fetch(`http://127.0.0.1:${cfg.librespotApiPort}/status`);
    if (response.status === 200) {
      const data = await response.json();
      if (data?.username) {
        paired = true;
        console.log(`\nPaired as Spotify user ${data.username}. Credentials cached in ${cfg.librespotConfigDir}.`);
        child.kill('SIGTERM');
        process.exit(0);
      }
    }
  } catch {
    // API not up yet
  }
  if (!paired && Date.now() - started < 10 * 60 * 1000) {
    setTimeout(pollAuth, 1500);
  }
}

child.stderr.on('data', (chunk) => {
  const lines = String(chunk).split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    const prompt = parseAuthPrompt(line);
    if (prompt) {
      console.log(`Visit: ${prompt.url}`);
      console.log(`Code:  ${prompt.code}`);
    } else if (!/token|credential|authorization/i.test(line)) {
      console.log(line);
    }
  }
});

child.on('error', (error) => {
  console.error(`Could not start go-librespot (${cfg.librespotPath}): ${error.message}`);
  process.exit(1);
});

child.on('close', (code) => {
  if (!paired) {
    console.error(`go-librespot exited before pairing completed (code ${code}).`);
    if (!existsSync(path.join(cfg.librespotConfigDir, 'state.json'))) {
      console.error('No cached credentials were written.');
    }
    process.exit(code || 1);
  }
});

setTimeout(pollAuth, 1000);
