import crypto from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(rootDir, '.env');
dotenv.config({ path: envPath });

const clientId = process.env.SPOTIFY_CLIENT_ID;
const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
const redirectUri = process.env.SPOTIFY_REDIRECT_URI || 'http://127.0.0.1:8888/callback';

if (!clientId || !clientSecret) {
  console.error('Missing SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET. Put them in .env first.');
  process.exit(1);
}

const scopes = (process.env.SPOTIFY_SCOPES || 'user-read-currently-playing user-modify-playback-state').trim();
const redirect = new URL(redirectUri);
const state = crypto.randomBytes(12).toString('hex');

const authorizeParams = new URLSearchParams({
  response_type: 'code',
  client_id: clientId,
  scope: scopes,
  redirect_uri: redirectUri,
  state
});
// Spotify rejects "+" as a scope separator, so encode spaces as %20.
const authorizeUrl = `https://accounts.spotify.com/authorize?${authorizeParams.toString().replace(/\+/g, '%20')}`;

console.log('\n1. Make sure this exact Redirect URI is saved in your Spotify app settings:');
console.log(`   ${redirectUri}\n`);
console.log('2. Open this URL in a browser and approve access (or just type http://127.0.0.1:8888 in the address bar):\n');
console.log(authorizeUrl);
console.log('\n   Short link: http://127.0.0.1:8888/go\n');
console.log('\nWaiting for the callback...');

function saveRefreshToken(refreshToken) {
  const line = `SPOTIFY_REFRESH_TOKEN=${refreshToken}`;
  if (existsSync(envPath)) {
    const contents = readFileSync(envPath, 'utf8');
    if (/^SPOTIFY_REFRESH_TOKEN=.*$/m.test(contents)) {
      writeFileSync(envPath, contents.replace(/^SPOTIFY_REFRESH_TOKEN=.*$/m, line));
    } else {
      writeFileSync(envPath, `${contents.trimEnd()}\n${line}\n`);
    }
    console.log(`Saved the refresh token to ${envPath}.`);
  } else {
    console.log('\nAdd this line to your .env file:\n');
    console.log(line);
  }
}

function finish(exitCode) {
  setTimeout(() => {
    server.close();
    server.closeAllConnections?.();
    process.exit(exitCode);
  }, 750);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  if (url.pathname === '/' || url.pathname === '/go') {
    res.writeHead(302, { Location: authorizeUrl }).end('Redirecting to Spotify...');
    return;
  }
  if (url.pathname !== redirect.pathname) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  const returnedState = url.searchParams.get('state');
  console.log(
    `[auth] callback request: code=${code ? 'present' : 'missing'} error=${error ?? 'none'} state=${returnedState ?? 'missing'}`
  );

  if (!code && !error) {
    res
      .writeHead(400, { 'Content-Type': 'text/plain' })
      .end('No authorization code in this request. Open the authorize URL printed in the terminal.');
    return;
  }
  if (error || !code) {
    res.writeHead(400, { 'Content-Type': 'text/plain' }).end(`Spotify returned an error: ${error ?? 'no code'}`);
    console.error(`\nSpotify returned an error: ${error ?? 'no code'}. Check that the Redirect URI matches exactly.`);
    finish(1);
    return;
  }
  if (returnedState !== state) {
    res
      .writeHead(400, { 'Content-Type': 'text/plain' })
      .end('State mismatch. Open the newest authorize URL from the terminal again.');
    console.error(
      `\nState mismatch (got state=${returnedState ?? 'missing'}, expected ${state}). Still waiting; open the authorize URL from the terminal again.`
    );
    return;
  }

  try {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri
      }).toString()
    });
    const data = await response.json();
    if (!response.ok || !data.refresh_token) {
      throw new Error(data.error_description || data.error || `HTTP ${response.status}`);
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Success! You can close this tab and return to the terminal.');
    console.log('\nSpotify authorization complete.');
    saveRefreshToken(data.refresh_token);
    finish(0);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end(`Token exchange failed: ${err.message}`);
    console.error(`\nToken exchange failed: ${err.message}`);
    finish(1);
  }
});

server.on('error', (err) => {
  console.error(`Could not start the local callback server on ${redirect.host}: ${err.message}`);
  console.error('Is another copy of this script running, or is port 8888 busy?');
  process.exit(1);
});

const listenHost = redirect.hostname === 'localhost' ? '127.0.0.1' : redirect.hostname;
server.listen(Number(redirect.port || 80), listenHost);
