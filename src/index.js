import { spawnSync } from 'node:child_process';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { config, spotifyReady } from './config.js';
import { handleInteraction, registerCommands } from './commands.js';
import { startSyncLoop } from './sync.js';
import * as voice from './voice.js';

if (!config.discordToken) {
  console.error('DISCORD_TOKEN is missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

function checkBinary(label, command, args) {
  const result = spawnSync(command, args, { stdio: 'ignore' });
  if (result.error) {
    console.warn(`[startup] ${label} not found (${command}). Install it or set its path in .env.`);
  }
}

checkBinary('yt-dlp', config.ytdlpPath, ['--version']);
checkBinary('ffmpeg', config.ffmpegPath, ['-version']);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates]
});

let readyHandled = false;
async function onReady() {
  if (readyHandled) return;
  readyHandled = true;
  console.log(`[bot] Logged in as ${client.user.tag}`);
  try {
    await registerCommands(client);
  } catch (error) {
    console.error('[commands] Failed to register slash commands:', error.message);
  }
  if (!spotifyReady) {
    console.warn('[startup] Spotify is not fully configured. /play (YouTube) works; /sync and /spotify are disabled.');
  }
  startSyncLoop(client);
}

client.once('clientReady', onReady);
if (Events.ClientReady !== 'clientReady') client.once('ready', onReady);

client.on('interactionCreate', (interaction) => {
  handleInteraction(interaction).catch((error) => console.error('[commands] Unhandled error:', error));
});

client.on('error', (error) => console.error('[bot] Client error:', error.message));

client.on('guildCreate', (guild) => {
  console.log(`[bot] Joined guild ${guild.id} (${guild.name})`);
});

client.on('guildDelete', (guild) => {
  console.log(`[bot] Removed from guild ${guild.id} (${guild.name ?? 'unknown'})`);
});

function shutdown() {
  console.log('[bot] Shutting down.');
  try {
    for (const guildId of client.guilds.cache.keys()) voice.leave(guildId);
  } catch {
    // ignore cleanup errors
  }
  try {
    client.destroy();
  } catch {
    // ignore cleanup errors
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(config.discordToken).catch((error) => {
  console.error('[bot] Login failed:', error.message);
  process.exit(1);
});
