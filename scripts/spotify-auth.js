#!/usr/bin/env node
/**
 * One-time Spotify sign-in is done through the headless desktop client + noVNC,
 * not go-librespot device pairing (AES audio keys are broken; go-librespot#279).
 *
 * This script only prints the sign-in steps. It does not start Spotify or open
 * a browser on the VPS.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadConfig } from '../src/config.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(rootDir, '.env') });
const cfg = loadConfig();

console.log(`SolSpotify uses the official Spotify Linux client (${cfg.deviceName}).`);
console.log(`Desktop data dir: ${cfg.spotifyDesktopDir}`);
console.log('');
console.log('One-time sign-in (VNC/noVNC are bound to 127.0.0.1 only):');
console.log('  1. Ensure spotify-headless + sign-in services are running:');
console.log('       sudo systemctl start spotify-headless spotify-signin-vnc spotify-signin-novnc');
console.log('  2. From your PC, open an SSH tunnel and leave it open:');
console.log('       ssh -L 6080:127.0.0.1:6080 <user>@<host>');
console.log('  3. Open http://localhost:6080/vnc.html → Connect (no password).');
console.log('  4. Scan the QR code, or click Log in (Epiphany opens for browser auth).');
console.log('  5. After Spotify is signed in, disable the viewers:');
console.log('       sudo systemctl disable --now spotify-signin-novnc spotify-signin-vnc');
console.log('  6. In Discord run /join, then pick the Connect speaker in Spotify.');
console.log('');
console.log('Full rebuild steps: see README.md and deploy/install-spotify-headless.sh');
