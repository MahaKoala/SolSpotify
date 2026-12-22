import { EmbedBuilder, MessageFlags, REST, Routes, SlashCommandBuilder } from 'discord.js';
import { config, divaReady, spotifyReady } from './config.js';
import * as diva from './diva.js';
import {
  friendlySpotifyError,
  getPlayerState,
  playSpotifyUri,
  previousSpotifyTrack,
  searchSpotifyTrack,
  setSpotifyPlaying,
  setSpotifyVolume,
  skipSpotifyTrack
} from './spotify.js';
import { disableSync, enableSync, isSyncEnabled } from './sync.js';
import { resolveTrack } from './ytdlp.js';
import * as voice from './voice.js';

const SPOTIFY_NOT_READY =
  'Spotify is not configured yet. Put SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env, run "npm run auth", then restart the bot.';

function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return 'live';
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(minutes).padStart(hours > 0 ? 2 : 1, '0');
  const ss = String(secs).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function buildCommands() {
  return [
    new SlashCommandBuilder().setName('join').setDescription('Join your current voice channel'),
    new SlashCommandBuilder().setName('leave').setDescription('Disconnect, clear the queue, and turn Spotify sync off'),
    new SlashCommandBuilder()
      .setName('play')
      .setDescription('Play a song from YouTube (search text, YouTube URL, or Spotify track link)')
      .addStringOption((option) =>
        option.setName('query').setDescription('Song name, YouTube URL, or Spotify track link').setRequired(true)
      ),
    new SlashCommandBuilder().setName('pause').setDescription('Pause Discord playback'),
    new SlashCommandBuilder().setName('resume').setDescription('Resume Discord playback'),
    new SlashCommandBuilder().setName('skip').setDescription('Skip the current track'),
    new SlashCommandBuilder().setName('stop').setDescription('Stop playback and clear the queue'),
    new SlashCommandBuilder().setName('queue').setDescription('Show the current track and the queue'),
    new SlashCommandBuilder()
      .setName('sync')
      .setDescription('Mirror your Spotify playback into Discord (control the bot from the Spotify app)')
      .addStringOption((option) =>
        option
          .setName('state')
          .setDescription('Turn Spotify sync on or off')
          .setRequired(true)
          .addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' })
      ),
    new SlashCommandBuilder()
      .setName('spotify')
      .setDescription('Control your Spotify playback from Discord')
      .addSubcommand((sub) => sub.setName('status').setDescription('Show what is playing on Spotify'))
      .addSubcommand((sub) => sub.setName('pause').setDescription('Pause Spotify'))
      .addSubcommand((sub) => sub.setName('resume').setDescription('Resume Spotify'))
      .addSubcommand((sub) => sub.setName('next').setDescription('Next track on Spotify'))
      .addSubcommand((sub) => sub.setName('previous').setDescription('Previous track on Spotify'))
      .addSubcommand((sub) =>
        sub
          .setName('play')
          .setDescription('Search Spotify and play a track')
          .addStringOption((option) => option.setName('query').setDescription('Song to play on Spotify').setRequired(true))
      )
      .addSubcommand((sub) =>
        sub
          .setName('volume')
          .setDescription('Set Spotify volume')
          .addIntegerOption((option) =>
            option.setName('percent').setDescription('Volume from 0 to 100').setRequired(true).setMinValue(0).setMaxValue(100)
          )
      ),
    new SlashCommandBuilder().setName('help').setDescription('How to use this bot')
  ].map((command) => command.toJSON());
}

export async function registerCommands(client) {
  const rest = new REST({ version: '10' }).setToken(config.discordToken);
  const body = buildCommands();
  if (config.guildId) {
    await rest.put(Routes.applicationGuildCommands(client.user.id, config.guildId), { body });
    console.log(`[commands] Registered ${body.length} slash commands in guild ${config.guildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(client.user.id), { body });
    console.log(
      `[commands] Registered ${body.length} global slash commands. This can take up to an hour to show up; set GUILD_ID in .env for instant registration while testing.`
    );
  }
}

function getVoiceChannel(interaction) {
  const guild = interaction.guild;
  if (!guild) {
    console.log('[debug] interaction has no cached guild:', interaction.guildId);
    return null;
  }
  const voiceState = guild.voiceStates.cache.get(interaction.user.id);
  if (voiceState?.channel) return voiceState.channel;
  const member = guild.members.resolve(interaction.user.id);
  if (member?.voice?.channel) return member.voice.channel;
  console.log('[debug] voice channel not found for', interaction.user.id, JSON.stringify({
    guildId: guild.id,
    voiceStatesSize: guild.voiceStates.cache.size,
    voiceStates: [...guild.voiceStates.cache.values()].map((state) => ({ id: state.id, channelId: state.channelId })),
    memberCached: Boolean(member),
    memberVoiceChannelId: member?.voice?.channelId ?? null,
    interactionMemberType: interaction.member?.constructor?.name ?? null,
    interactionMemberVoiceChannelId: interaction.member?.voice?.channelId ?? null
  }));
  return null;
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
  console.log(`[commands] /${interaction.commandName} from ${interaction.user.id} in guild ${interaction.guildId ?? 'none'} (guilds cached: ${interaction.client.guilds.cache.size})`);
  try {
    switch (interaction.commandName) {
      case 'join':
        return await handleJoin(interaction);
      case 'leave':
        return await handleLeave(interaction);
      case 'play':
        return await handlePlay(interaction);
      case 'pause':
        return await handlePause(interaction);
      case 'resume':
        return await handleResume(interaction);
      case 'skip':
        return await handleSkip(interaction);
      case 'stop':
        return await handleStop(interaction);
      case 'queue':
        return await handleQueue(interaction);
      case 'sync':
        return await handleSync(interaction);
      case 'spotify':
        return await handleSpotify(interaction);
      case 'help':
        return await handleHelp(interaction);
      default:
        return;
    }
  } catch (error) {
    console.error(`[commands] /${interaction.commandName} failed:`, error);
    await replyError(interaction, `Something went wrong: ${error.message}`);
  }
}

async function handleJoin(interaction) {
  const voiceChannel = getVoiceChannel(interaction);
  if (!voiceChannel) return replyError(interaction, 'Join a voice channel first.');
  if (divaReady) {
    await diva.ensureConnected(interaction.guild.id);
    await diva.join(interaction.guild.id, voiceChannel.id);
    return interaction.reply({ content: `Asked Diva to join **${voiceChannel.name}**.`, flags: MessageFlags.Ephemeral });
  }
  await voice.joinChannel(interaction.guild, voiceChannel);
  return interaction.reply({ content: `Joined **${voiceChannel.name}**.`, flags: MessageFlags.Ephemeral });
}

async function handleLeave(interaction) {
  const guildId = interaction.guild.id;
  const left = voice.leave(guildId);
  const syncWasOn = disableSync(guildId);
  let divaStopped = false;
  if (divaReady) {
    try {
      await diva.stop(guildId);
      divaStopped = true;
    } catch (error) {
      console.error('[commands] could not stop Diva:', error.message);
    }
  }
  if (!left && !syncWasOn && !divaStopped) {
    return interaction.reply({ content: 'I was not connected.', flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: divaReady ? 'Stopped Diva and turned Spotify sync off.' : 'Left the voice channel and turned Spotify sync off.',
    flags: MessageFlags.Ephemeral
  });
}

async function handlePlay(interaction) {
  const voiceChannel = getVoiceChannel(interaction);
  if (!voiceChannel) return replyError(interaction, 'Join a voice channel first.');
  const query = interaction.options.getString('query', true);
  await interaction.deferReply();
  if (divaReady) {
    try {
      const guildId = interaction.guild.id;
      await diva.ensureConnected(guildId);
      if (diva.getStatus(guildId)?.sameVc !== true) {
        await diva.join(guildId, voiceChannel.id);
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      await diva.playNow(guildId, query);
      return interaction.editReply(`Asked Diva to play **${query}**.`);
    } catch (error) {
      return interaction.editReply(`Could not play that via Diva: ${error.message}`);
    }
  }
  try {
    const resolved = await resolveTrack(query);
    const track = { ...resolved, requestedBy: interaction.user.username };
    const { started } = await voice.playTrack(interaction.guild, voiceChannel, track);
    if (started) return interaction.editReply(`Now playing **${track.title}**`);
    const position = voice.getStatus(interaction.guild.id).queue.length;
    return interaction.editReply(`Added **${track.title}** to the queue (position ${position}).`);
  } catch (error) {
    return interaction.editReply(`Could not play that: ${error.message}`);
  }
}

async function handlePause(interaction) {
  if (divaReady) {
    await diva.pause(interaction.guild.id);
    return interaction.reply({ content: 'Paused.', flags: MessageFlags.Ephemeral });
  }
  const ok = voice.pause(interaction.guild.id);
  return interaction.reply({ content: ok ? 'Paused.' : 'Nothing is playing.', flags: MessageFlags.Ephemeral });
}

async function handleResume(interaction) {
  if (divaReady) {
    await diva.play(interaction.guild.id);
    return interaction.reply({ content: 'Resumed.', flags: MessageFlags.Ephemeral });
  }
  const ok = voice.resume(interaction.guild.id);
  return interaction.reply({ content: ok ? 'Resumed.' : 'Nothing is paused.', flags: MessageFlags.Ephemeral });
}

async function handleSkip(interaction) {
  if (divaReady) {
    await diva.skip(interaction.guild.id);
    return interaction.reply({ content: 'Skipped.', flags: MessageFlags.Ephemeral });
  }
  const ok = voice.skip(interaction.guild.id);
  return interaction.reply({ content: ok ? 'Skipped.' : 'Nothing is playing.', flags: MessageFlags.Ephemeral });
}

async function handleStop(interaction) {
  if (divaReady) {
    await diva.stop(interaction.guild.id);
    return interaction.reply({ content: 'Stopped Diva playback.', flags: MessageFlags.Ephemeral });
  }
  const ok = voice.stop(interaction.guild.id);
  return interaction.reply({
    content: ok ? 'Stopped and cleared the queue.' : 'Nothing is playing.',
    flags: MessageFlags.Ephemeral
  });
}

async function handleQueue(interaction) {
  const guildId = interaction.guild.id;
  if (divaReady) return replyDivaQueue(interaction, guildId);
  const status = voice.getStatus(guildId);
  const embed = new EmbedBuilder().setTitle('Playback').setColor(0x1db954);
  if (status.current) {
    embed.setDescription(
      [
        `**Now ${status.paused ? 'paused' : 'playing'}:** ${status.current.title} (${formatDuration(status.current.durationSeconds)})`,
        `Requested by ${status.current.requestedBy}`
      ].join('\n')
    );
  } else {
    embed.setDescription(status.connected ? 'Nothing is playing.' : 'Not connected to a voice channel.');
  }
  if (status.queue.length > 0) {
    const upcoming = status.queue
      .slice(0, 10)
      .map((track, index) => `${index + 1}. ${track.title} (${formatDuration(track.durationSeconds)})`)
      .join('\n');
    const extra = status.queue.length > 10 ? `\n...and ${status.queue.length - 10} more` : '';
    embed.addFields({ name: `Up next (${status.queue.length})`, value: upcoming + extra });
  }
  if (isSyncEnabled(guildId)) embed.setFooter({ text: 'Spotify sync is ON' });
  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function replyDivaQueue(interaction, guildId) {
  const embed = new EmbedBuilder().setTitle('Playback').setColor(0x1db954);
  const state = diva.getPlayerState(guildId);
  if (state?.currentTrack) {
    const track = state.currentTrack;
    const durationSeconds = typeof track.duration === 'number' ? track.duration / 1000 : null;
    embed.setDescription(
      [
        `**Now ${state.playing ? 'playing' : 'paused'}:** ${track.title} - ${track.author ?? 'Unknown'} (${formatDuration(durationSeconds)})`,
        'Source: Diva'
      ].join('\n')
    );
    const queue = Array.isArray(state.queue) ? state.queue : [];
    if (queue.length > 0) {
      const upcoming = queue
        .slice(0, 10)
        .map((item, index) => `${index + 1}. ${item.title}${item.author ? ` - ${item.author}` : ''}`)
        .join('\n');
      const extra = queue.length > 10 ? `\n...and ${queue.length - 10} more` : '';
      embed.addFields({ name: `Up next (${queue.length})`, value: upcoming + extra });
    }
  } else {
    embed.setDescription(
      diva.isConnected() ? 'No player state from Diva yet. Start a song or run /sync on.' : 'Diva gateway is not connected yet.'
    );
  }
  if (isSyncEnabled(guildId)) embed.setFooter({ text: 'Spotify sync is ON' });
  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleSync(interaction) {
  if (!spotifyReady) return replyError(interaction, SPOTIFY_NOT_READY);
  const state = interaction.options.getString('state', true);
  const guildId = interaction.guild.id;
  if (state === 'off') {
    disableSync(guildId);
    return interaction.reply({
      content: 'Spotify sync is off. I will only play what you queue with /play.',
      flags: MessageFlags.Ephemeral
    });
  }
  const voiceChannel = getVoiceChannel(interaction);
  if (!voiceChannel) return replyError(interaction, 'Join a voice channel first, then run /sync on.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (divaReady) {
    try {
      await diva.ensureConnected(guildId);
      await diva.join(guildId, voiceChannel.id);
    } catch (error) {
      return interaction.editReply(`Could not connect to Diva: ${error.message}`);
    }
  } else {
    await voice.joinChannel(interaction.guild, voiceChannel);
  }
  enableSync(guildId, voiceChannel.id);
  return interaction.editReply(
    divaReady
      ? 'Spotify sync is on (Diva mode). Play, pause, or skip on any Spotify device and Diva will follow within a few seconds.'
      : 'Spotify sync is on. Play, pause, or skip on any Spotify device and I will follow within a few seconds.'
  );
}

async function handleSpotify(interaction) {
  if (!spotifyReady) return replyError(interaction, SPOTIFY_NOT_READY);
  const sub = interaction.options.getSubcommand(true);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    switch (sub) {
      case 'status': {
        const state = await getPlayerState();
        if (!state) return interaction.editReply('Nothing is playing on Spotify right now.');
        const device = state.deviceName ? ` on ${state.deviceName}` : '';
        const syncNote = isSyncEnabled(interaction.guild.id) ? '\nSpotify sync is ON in this server.' : '';
        return interaction.editReply(
          `${state.isPlaying ? 'Playing' : 'Paused'}: **${state.trackName}** - ${state.artists.join(', ')}${device}${syncNote}`
        );
      }
      case 'pause':
        await setSpotifyPlaying(false);
        return interaction.editReply('Paused Spotify.');
      case 'resume':
        await setSpotifyPlaying(true);
        return interaction.editReply('Resumed Spotify.');
      case 'next':
        await skipSpotifyTrack();
        return interaction.editReply('Skipped to the next Spotify track.');
      case 'previous':
        await previousSpotifyTrack();
        return interaction.editReply('Went back to the previous Spotify track.');
      case 'play': {
        const query = interaction.options.getString('query', true);
        const track = await searchSpotifyTrack(query);
        if (!track) return interaction.editReply(`Could not find "${query}" on Spotify.`);
        await playSpotifyUri(track.uri);
        return interaction.editReply(`Playing on Spotify: **${track.name}** - ${track.artists.join(', ')}`);
      }
      case 'volume': {
        const percent = interaction.options.getInteger('percent', true);
        await setSpotifyVolume(percent);
        return interaction.editReply(`Spotify volume set to ${percent}%.`);
      }
      default:
        return interaction.editReply('Unknown Spotify subcommand.');
    }
  } catch (error) {
    return interaction.editReply(friendlySpotifyError(error));
  }
}

async function handleHelp(interaction) {
  const embed = new EmbedBuilder()
    .setTitle('Spotify-controlled music bot')
    .setColor(0x1db954)
    .setDescription(
      [
        '**Control from Spotify (the main feature)**',
        '1. Join a voice channel.',
        '2. Run `/sync on`.',
        '3. Open Spotify on any device and play, pause, or skip. The bot follows along in Discord within a few seconds.',
        '4. `/sync off` stops mirroring.',
        '',
        '**Control from Discord**',
        '`/play` search YouTube or paste a YouTube / Spotify track link',
        '`/pause` `/resume` `/skip` `/stop` `/queue`',
        '`/join` `/leave`',
        '`/spotify status|pause|resume|next|previous|play|volume` controls your Spotify account itself',
        '',
        divaReady
          ? 'Playback engine: Diva bridge is active; Discord commands and Spotify sync are forwarded to Diva.'
          : 'Audio is matched and streamed from YouTube; Spotify provides the controls and track list, not the audio.'
      ].join('\n')
    );
  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}
