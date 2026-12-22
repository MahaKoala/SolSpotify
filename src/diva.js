import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { decode, encode } from '@msgpack/msgpack';
import { io } from 'socket.io-client';
import { config, divaReady } from './config.js';

const API_BASE = 'https://divabot.xyz';
const GQL_URL = `${API_BASE}/api/v3`;
const WS_TOKEN_QUERY = 'query GetWSToken {\n  wsToken {\n    token\n    expiresAt\n  }\n}';

const sha256hex = (value) => crypto.createHash('sha256').update(value).digest('hex');
const sha256raw = (value) => crypto.createHash('sha256').update(value).digest();

function varint(value) {
  let v = BigInt(value);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

const fieldBytes = (field, buffer) => Buffer.concat([varint((field << 3) | 2), varint(buffer.length), buffer]);
const fieldVarint = (field, value) => Buffer.concat([varint((field << 3) | 0), varint(value)]);
const randomBytes = (min, max) => crypto.randomBytes(min + crypto.randomInt(0, max - min + 1));

function parseProtobuf(buffer) {
  const fields = {};
  let offset = 0;
  const readVarint = () => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = buffer[offset++];
      result |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) break;
      shift += 7n;
    }
    return result;
  };
  while (offset < buffer.length) {
    const tag = Number(readVarint());
    const field = tag >> 3;
    const wire = tag & 7;
    if (wire === 0) {
      fields[field] = Number(readVarint());
    } else if (wire === 2) {
      const length = Number(readVarint());
      fields[field] = buffer.subarray(offset, offset + length);
      offset += length;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wire}`);
    }
  }
  return fields;
}

class DivaGql {
  constructor(cookie) {
    this.cookie = cookie;
    this.sessionId = crypto.randomBytes(32).toString('hex');
    this.secret = sha256hex(`${this.sessionId}client-secret`);
    this.skew = 0;
    this.keystream = sha256raw(`${this.sessionId}:xor-layer`);
  }

  xor(buffer) {
    const out = Buffer.alloc(buffer.length);
    for (let i = 0; i < buffer.length; i++) out[i] = buffer[i] ^ this.keystream[i % this.keystream.length];
    return out;
  }

  keyFor(timestamp) {
    const bucket = (300000 * Math.floor(timestamp / 300000)).toString(36);
    return Buffer.from(sha256hex(`${this.secret}:${this.sessionId}:${bucket}`), 'hex');
  }

  encryptRequest(payload) {
    const timestamp = Date.now() + this.skew;
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', this.keyFor(timestamp), iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    const signature = sha256hex(this.sessionId + timestamp).slice(0, 8);
    const request = Buffer.concat([
      fieldBytes(1, randomBytes(16, 64)),
      fieldBytes(2, ciphertext),
      fieldVarint(3, crypto.randomInt(0, 2 ** 32)),
      fieldBytes(4, iv),
      fieldBytes(5, randomBytes(8, 32)),
      fieldVarint(6, timestamp),
      fieldBytes(7, Buffer.from(signature, 'hex')),
      fieldBytes(8, randomBytes(24, 128)),
      fieldVarint(9, crypto.randomInt(0, 1000))
    ]);
    return this.xor(request);
  }

  decryptResponse(buffer) {
    const fields = parseProtobuf(this.xor(buffer));
    const timestamp = Number(fields[6]);
    const iv = Buffer.from(fields[4]);
    const decipher = crypto.createDecipheriv('aes-256-cbc', this.keyFor(timestamp), iv);
    const plaintext = Buffer.concat([decipher.update(Buffer.from(fields[2])), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8'));
  }

  async query(query, variables, operationName, allowRetry = true) {
    const payload = { query };
    if (variables !== undefined) payload.variables = variables;
    if (operationName !== undefined) payload.operationName = operationName;
    const response = await fetch(GQL_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-protobuf',
        'X-Session-Id': this.sessionId,
        Cookie: this.cookie,
        Origin: API_BASE,
        Referer: `${API_BASE}/webplayer`,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      },
      body: this.encryptRequest(payload)
    });

    if (response.status === 400 && allowRetry) {
      const text = await response.text();
      const dateHeader = response.headers.get('date');
      if (dateHeader) {
        const serverSkew = Date.parse(dateHeader) - Date.now();
        if (Math.abs(serverSkew) > 30_000) {
          this.skew = serverSkew;
          return this.query(query, variables, operationName, false);
        }
      }
      throw new Error(`Diva GraphQL rejected the request: ${text.slice(0, 200)}`);
    }

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Diva GraphQL HTTP ${response.status}: ${text.slice(0, 200)}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    const raw = Buffer.from(await response.arrayBuffer());
    if (contentType.includes('protobuf') || contentType.includes('octet-stream')) {
      return this.decryptResponse(raw);
    }
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch {
      throw new Error('Diva GraphQL returned an unexpected response');
    }
  }
}

const msgpackParser = {
  protocol: 5,
  Encoder: class {
    encode(packet) {
      return [Buffer.from(encode(packet))];
    }
  },
  Decoder: class extends EventEmitter {
    add(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      this.emit('decoded', decode(buffer));
    }
    destroy() {}
  }
};

const runtime = {
  gql: null,
  token: null,
  socket: null,
  connecting: null,
  guilds: new Set(),
  playerStates: new Map(),
  statuses: new Map()
};

function gqlClient() {
  if (!runtime.gql) runtime.gql = new DivaGql(config.divaCookie);
  return runtime.gql;
}

async function fetchWsToken() {
  if (runtime.token && Date.now() < runtime.token.expiresAt - 60_000) return runtime.token.value;
  const result = await gqlClient().query(WS_TOKEN_QUERY);
  if (result?.errors?.length) throw new Error(result.errors[0].message ?? 'Diva GraphQL error');
  const wsToken = result?.data?.wsToken;
  if (!wsToken?.token) throw new Error('Diva did not return a websocket token');
  const expiresAt = Date.parse(wsToken.expiresAt);
  runtime.token = {
    value: wsToken.token,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 5 * 60_000
  };
  return runtime.token.value;
}

function subscribeGuild(guildId) {
  if (!runtime.socket?.connected) return;
  runtime.socket.emit('msg', { botId: config.divaBotId, guildId, action: 'status' });
  runtime.socket.emit('msg', { botId: config.divaBotId, guildId, action: 'get_state' });
}

function handleGatewayMessage(message) {
  if (!message || typeof message !== 'object') return;
  const { guildId, type, payload } = message;
  if (!guildId || !type) return;
  if (type === 'player_state') runtime.playerStates.set(guildId, payload ?? null);
  else if (type === 'status') runtime.statuses.set(guildId, payload ?? null);
  else if (type === 'notification' && payload?.message) console.log(`[diva:${guildId}] ${payload.message}`);
}

export function ensureConnected(guildId) {
  if (!divaReady) return Promise.reject(new Error('Diva is not configured (DIVA_COOKIE is missing).'));
  if (guildId) runtime.guilds.add(guildId);
  if (runtime.socket?.connected) {
    if (guildId) subscribeGuild(guildId);
    return Promise.resolve(runtime.socket);
  }
  if (runtime.connecting) return runtime.connecting;

  runtime.connecting = new Promise((resolve, reject) => {
    const socket = io(config.divaGatewayUrl, {
      parser: msgpackParser,
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      upgrade: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 8000,
      timeout: 15_000,
      auth: (callback) => {
        fetchWsToken()
          .then((token) => callback({ token }))
          .catch((error) => {
            console.error('[diva] could not obtain websocket token:', error.message);
            callback({ token: '' });
          });
      }
    });
    runtime.socket = socket;

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      runtime.connecting = null;
      reject(new Error('Timed out connecting to the Diva gateway.'));
    }, 15_000);

    socket.on('connect', () => {
      runtime.connecting = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(socket);
      }
      for (const id of runtime.guilds) subscribeGuild(id);
    });
    socket.on('connect_error', (error) => {
      const message = String(error?.message ?? error);
      if (/unauthori[sz]ed/i.test(message)) runtime.token = null;
      console.error('[diva] gateway connect error:', message);
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        runtime.connecting = null;
        reject(new Error(message));
      }
    });
    socket.on('disconnect', (reason) => console.log('[diva] gateway disconnected:', reason));
    socket.on('msg', handleGatewayMessage);
  });
  return runtime.connecting;
}

async function send(guildId, action, data = {}) {
  const socket = await ensureConnected(guildId);
  socket.emit('msg', { botId: config.divaBotId, guildId, action, ...data });
}

export function join(guildId, voiceChannelId) {
  return send(guildId, 'join', { voiceChannelId });
}

export function playNow(guildId, query) {
  return send(guildId, 'play_now', { query });
}

export function addTrack(guildId, query) {
  return send(guildId, 'add_track', { query });
}

export function play(guildId) {
  return send(guildId, 'play');
}

export function pause(guildId) {
  return send(guildId, 'pause');
}

export function skip(guildId) {
  return send(guildId, 'skip');
}

export function stop(guildId) {
  return send(guildId, 'stop');
}

export function getPlayerState(guildId) {
  return runtime.playerStates.get(guildId) ?? null;
}

export function getStatus(guildId) {
  return runtime.statuses.get(guildId) ?? null;
}

export function isConnected() {
  return Boolean(runtime.socket?.connected);
}

export function queryForSpotify(state) {
  const id = state?.trackId;
  if (id && !String(id).startsWith('local:')) return `https://open.spotify.com/track/${id}`;
  return `${(state?.artists ?? []).join(' ')} - ${state?.trackName ?? ''}`.trim();
}
