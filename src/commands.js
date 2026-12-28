import { EmbedBuilder, MessageFlags, REST, Routes, SlashCommandBuilder } from 'discord.js';
import { config } from './config.js';
import { actorFromInteraction, authorizeControl, isPublicCommand } from './permissions.js';
import {
  connectSupervisor,
  getCombinedStatus,
  getVolume,
  joinAndPlay,
  leaveGuild,
  reconnect,
  setVolume
} from './session.js';
import { logInfo } from './redact.js';

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return 'live';
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(minutes).padStart(hours > 0 ? 2 : 1, '0');
  const ss = String(secs).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function buildCommands() {
  return [
    new SlashCommandBuilder().setName('join').setDescription('Join your voice channel and play Spotify Connect audio'),
    new SlashCommandBuilder().setName('leave').setDescription('Disconnect from the voice channel'),
    new SlashCommandBuilder().setName('status').setDescription('Show Spotify Connect, voice, and track status'),
    new SlashCommandBuilder()
      .setName('volume')
      .setDescription('Set Discord playback volume')
      .addIntegerOption((option) =>
        option.setName('percent').setDescription('Volume from 0 to 100').setRequired(true).setMinValue(0).setMaxValue(100)
      ),
    new SlashCommandBuilder()
      .setName('reconnect')
      .setDescription('Restart PulseAudio capture and rejoin voice if possible'),
    new SlashCommandBuilder()
      .setName('spotify')
      .setDescription('Control the SolSpotify Connect speaker')
      .addSubcommand((sub) => sub.setName('pause').setDescription('Pause Spotify Connect playback'))
      .addSubcommand((sub) => sub.setName('resume').setDescription('Resume Spotify Connect playback'))
      .addSubcommand((sub) => sub.setName('next').setDescription('Skip to the next track'))
      .addSubcommand((sub) => sub.setName('previous').setDescription('Go to the previous track')),
    new SlashCommandBuilder().setName('help').setDescription('How to use this bot')
  ].map((command) => command.toJSON());
}

export async function registerCommands(client) {
  const rest = new REST({ version: '10' }).setToken(config.discordToken);
  const body = buildCommands();
  if (config.guildId) {
    await rest.put(Routes.applicationGuildCommands(client.user.id, config.guildId), { body });
    logInfo(`[commands] Registered ${body.length} slash commands in guild ${config.guildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(client.user.id), { body });
    logInfo(
      `[commands] Registered ${body.length} global slash commands. This can take up to an hour to show up; set GUILD_ID in .env for instant registration while testing.`
    );
  }
}

function getVoiceChannel(interaction) {
  const guild = interaction.guild;
  if (!guild) return null;
  const voiceState = guild.voiceStates.cache.get(interaction.user.id);
  if (voiceState?.channel) return voiceState.channel;
  const member = guild.members.resolve(interaction.user.id);
  if (member?.voice?.channel) return member.voice.channel;
  return interaction.member?.voice?.channel ?? null;
}

async function replyError(interaction, content) {
  if (interaction.deferred || interaction.replied) {
    try {
      await interaction.editReply({ content });
    } catch {
      // interaction expired
    }
    return;
  }
  try {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  } catch {
    // interaction expired
  }
}

export async function handleInteraction(interaction) {
  if (!interaction.isChatInputCommand()) return;
  logInfo(
    `[commands] /${interaction.commandName} from ${interaction.user.id} in guild ${interaction.guildId ?? 'none'}`
  );
  try {
    if (!isPublicCommand(interaction.commandName)) {
      const auth = authorizeControl(actorFromInteraction(interaction), config);
      if (!auth.ok) return replyError(interaction, auth.reason);
    }
    switch (interaction.commandName) {
      case 'join':
        return await handleJoin(interaction);
      case 'leave':
        return await handleLeave(interaction);
      case 'status':
        return await handleStatus(interaction);
      case 'volume':
        return await handleVolume(interaction);
      case 'reconnect':
        return await handleReconnect(interaction);
      case 'spotify':
        return await handleSpotify(interaction);
      case 'help':
        return await handleHelp(interaction);
      default:
        return;
    }
  } catch (error) {
    logInfo(`[commands] /${interaction.commandName} failed: ${error.message}`);
    await replyError(interaction, `Something went wrong: ${error.message}`);
  }
}

async function handleJoin(interaction) {
  const voiceChannel = getVoiceChannel(interaction);
  if (!voiceChannel) return replyError(interaction, 'Join a voice channel first.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await joinAndPlay(interaction.guild, voiceChannel);
  const connect = connectSupervisor.getStatus();
  const pairHint = connect.authPrompt
    ? `\nSpotify pairing needed: open ${connect.authPrompt.url} and enter code ${connect.authPrompt.code}.`
    : '';
  return interaction.editReply(
    `Joined **${voiceChannel.name}**. Select **${config.deviceName}** in Spotify Connect and press play.${pairHint}`
  );
}

async function handleLeave(interaction) {
  const left = leaveGuild(interaction.guild.id);
  if (!left) {
    return interaction.reply({ content: 'I was not connected.', flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({ content: 'Left the voice channel.', flags: MessageFlags.Ephemeral });
}

async function handleStatus(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const status = await getCombinedStatus(interaction.guild.id);
  const embed = new EmbedBuilder().setTitle('SolSpotify').setColor(0x1db954);
  const connect = status.connect;
  const lines = [
    `Voice: ${status.voice.connected ? status.voice.connectionStatus : 'disconnected'}`,
    `Spotify Connect process: ${connect.running ? 'running' : 'stopped'}`,
    `Authenticated: ${connect.authenticated ? 'yes' : 'no'}`,
    `Device: ${connect.deviceName}`,
    `Discord volume: ${Math.round(status.volume * 100)}%`
  ];
  if (!connect.authenticated) {
    lines.push('Not signed in: complete the one-time noVNC Spotify login (see README), then retry.');
  }
  if (connect.authPrompt) {
    lines.push(`Pairing: ${connect.authPrompt.url} (code ${connect.authPrompt.code})`);
  }
  if (connect.track) {
    lines.push(
      `${connect.paused ? 'Paused' : 'Playing'}: **${connect.track.name}** - ${connect.track.artists.join(', ')} (${formatDuration(connect.track.positionMs)} / ${formatDuration(connect.track.durationMs)})`
    );
  } else {
    lines.push('Nothing is playing on the Connect speaker.');
  }
  embed.setDescription(lines.join('\n'));
  return interaction.editReply({ embeds: [embed] });
}

async function handleVolume(interaction) {
  const percent = interaction.options.getInteger('percent', true);
  const volume = setVolume(percent / 100);
  return interaction.reply({
    content: `Discord volume set to ${Math.round(volume * 100)}%.`,
    flags: MessageFlags.Ephemeral
  });
}

async function handleReconnect(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const voiceChannel = getVoiceChannel(interaction);
  await reconnect(interaction.guild, voiceChannel);
  return interaction.editReply(
    voiceChannel
      ? `Restarted Spotify Connect and rejoined **${voiceChannel.name}**.`
      : 'Restarted Spotify Connect. Join a voice channel and run /join to resume Discord playback.'
  );
}

async function handleSpotify(interaction) {
  const sub = interaction.options.getSubcommand(true);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (sub === 'pause') await connectSupervisor.playerCommand('/player/pause');
    else if (sub === 'resume') await connectSupervisor.playerCommand('/player/resume');
    else if (sub === 'next') await connectSupervisor.playerCommand('/player/next');
    else if (sub === 'previous') await connectSupervisor.playerCommand('/player/prev');
    else return interaction.editReply('Unknown Spotify subcommand.');
    return interaction.editReply(`Spotify Connect: ${sub} sent.`);
  } catch (error) {
    return interaction.editReply(error.message);
  }
}

async function handleHelp(interaction) {
  const embed = new EmbedBuilder()
    .setTitle('SolSpotify')
    .setColor(0x1db954)
    .setDescription(
      [
        'This bot is a Spotify Connect speaker. Audio comes straight from the official Spotify Linux client, not YouTube.',
        '',
        `1. Sign in once on the VPS via noVNC (see README), then select the Connect speaker (often **${config.deviceName}** or the hostname).`,
        '2. Join a Discord voice channel and run `/join`.',
        '3. Play, pause, skip, and seek from Spotify. Discord stays in sync with the Connect stream.',
        '',
        '`/join` `/leave` `/status` `/volume` `/reconnect`',
        '`/spotify pause|resume|next|previous`',
        '',
        'Control commands are limited to configured user IDs, role IDs, or Manage Server.'
      ].join('\n')
    );
  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

export { getVolume };
