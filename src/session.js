import { AudioPipeline } from './audio.js';
import { connectSupervisor } from './connect.js';
import { config } from './config.js';
import { logError, logInfo } from './redact.js';
import * as voice from './voice.js';

let volume = config.volume;
let pipeline = new AudioPipeline({ getVolume: () => volume });
let drain = null;
let attachedGuildId = null;
let currentPcm = null;

function stopDrain() {
  if (!drain) return;
  drain.stream.off('data', drain.onData);
  drain = null;
}

function drainStream(stream) {
  stopDrain();
  const onData = () => {};
  stream.on('data', onData);
  drain = { stream, onData };
}

function attachPcm(pcmStream) {
  currentPcm = pcmStream;
  const output = pipeline.attach(pcmStream);
  if (attachedGuildId && voice.getStatus(attachedGuildId).connected) {
    stopDrain();
    voice.playStream(attachedGuildId, output);
  } else {
    drainStream(output);
  }
}

export function startSession() {
  connectSupervisor.on('spawn', (child) => {
    attachPcm(child.stdout);
  });
  connectSupervisor.on('exit', () => {
    pipeline.stop();
    stopDrain();
    currentPcm = null;
  });
  connectSupervisor.start();
}

export function getVolume() {
  return volume;
}

export function setVolume(next) {
  volume = Math.min(1, Math.max(0, next));
  return volume;
}

async function waitForPipeline(timeoutMs = 10_000) {
  const started = Date.now();
  while (!pipeline.fill && Date.now() - started < timeoutMs) {
    if (currentPcm) attachPcm(currentPcm);
    if (pipeline.fill) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export async function joinAndPlay(guild, channel) {
  await voice.joinChannel(guild, channel);
  attachedGuildId = guild.id;
  await waitForPipeline();
  if (!pipeline.fill && currentPcm) attachPcm(currentPcm);
  if (!pipeline.fill) {
    throw new Error(
      'Spotify Connect audio pipeline is not running yet. Check spotify-headless / parec logs.'
    );
  }
  stopDrain();
  voice.playStream(guild.id, pipeline.fill);
  logInfo(`[session] streaming Spotify Connect into guild ${guild.id}`);
}

export function leaveGuild(guildId) {
  const left = voice.leave(guildId);
  if (attachedGuildId === guildId) {
    attachedGuildId = null;
    if (pipeline.fill) drainStream(pipeline.fill);
  }
  return left;
}

export async function reconnect(guild, channel) {
  if (attachedGuildId) leaveGuild(attachedGuildId);
  connectSupervisor.killChild();
  connectSupervisor.spawnChild();
  await connectSupervisor.waitForApi();
  if (channel) await joinAndPlay(guild, channel);
}

export async function getCombinedStatus(guildId) {
  try {
    await connectSupervisor.refreshStatus();
  } catch (error) {
    logError('[session] status refresh failed:', error.message);
  }
  return {
    voice: voice.getStatus(guildId),
    connect: connectSupervisor.getStatus(),
    volume
  };
}

export function shutdownSession() {
  if (attachedGuildId) leaveGuild(attachedGuildId);
  voice.leaveAll();
  pipeline.stop();
  stopDrain();
  connectSupervisor.stop();
}

export { connectSupervisor };
