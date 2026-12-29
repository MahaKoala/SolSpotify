import { spawnSync } from 'node:child_process';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { generateDependencyReport } from '@discordjs/voice';
import { config, validateConfig } from './config.js';
import { handleInteraction, registerCommands } from './commands.js';
import { shutdownSession, startSession } from './session.js';
import { logError, logInfo, logWarn } from './redact.js';

try {
  validateConfig(config);
} catch (error) {
  logError(error.message);
  process.exit(1);
}

function checkBinary(label, command, args) {
  const result = spawnSync(command, args, { stdio: 'ignore' });
  if (result.error) {
    logWarn(`[startup] ${label} not found (${command}). Install it or set its path in .env.`);
    return false;
  }
  return true;
}

checkBinary('parec', process.env.PAREC_PATH ?? 'parec', ['--help']);
checkBinary('playerctl', 'playerctl', ['--version']);
checkBinary('ffmpeg', config.ffmpegPath, ['-version']);

const dependencyReport = generateDependencyReport();
logInfo(dependencyReport);
if (dependencyReport.includes('@snazzah/davey: not found')) {
  logError('[startup] @snazzah/davey is required for Discord DAVE voice encryption.');
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates]
});

let readyHandled = false;
async function onReady() {
  if (readyHandled) return;
  readyHandled = true;
  logInfo(`[bot] Logged in as ${client.user.tag}`);
  try {
    await registerCommands(client);
  } catch (error) {
    logError('[commands] Failed to register slash commands:', error.message);
  }
  startSession();
}

client.once('clientReady', onReady);
if (Events.ClientReady !== 'clientReady') client.once('ready', onReady);

client.on('interactionCreate', (interaction) => {
  handleInteraction(interaction).catch((error) => logError('[commands] Unhandled error:', error));
});

client.on('error', (error) => logError('[bot] Client error:', error.message));

client.on('guildCreate', (guild) => {
  logInfo(`[bot] Joined guild ${guild.id} (${guild.name})`);
});

client.on('guildDelete', (guild) => {
  logInfo(`[bot] Removed from guild ${guild.id} (${guild.name ?? 'unknown'})`);
});

function shutdown() {
  logInfo('[bot] Shutting down.');
  try {
    shutdownSession();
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
  logError('[bot] Login failed:', error.message);
  process.exit(1);
});
