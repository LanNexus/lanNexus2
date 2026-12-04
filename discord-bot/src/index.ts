import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  Client, DiscordAPIError, escapeMarkdown, Events, GatewayIntentBits, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
  type ButtonInteraction, type ChatInputCommandInteraction, type StringSelectMenuInteraction,
} from 'discord.js';
import { resolveGameIcons } from './game-icons';
import { listPublishedGames, type PublishedGame } from './games';
import { ballotMessage, gameLabel, resultsMessage } from './messages';
import { buildGamePolls } from './native-polls';
import { PollStore } from './polls';

const token = process.env.DISCORD_BOT_TOKEN?.trim();
const guildId = process.env.DISCORD_GUILD_ID?.trim();
if (!token || !guildId || !/^\d{17,20}$/.test(guildId)) {
  throw new Error('Set DISCORD_BOT_TOKEN and DISCORD_GUILD_ID in discord-bot/.env.');
}

const apiUrl = new URL(process.env.LANNEXUS_API_URL || 'http://localhost:3000/api/v1');
if (!['http:', 'https:'].includes(apiUrl.protocol) || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) {
  throw new Error('LANNEXUS_API_URL must be an HTTP(S) API base URL with no credentials, query, or fragment.');
}

const dataDir = new URL('../data/', import.meta.url);
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const store = new PollStore(new Database(fileURLToPath(new URL('polls.sqlite', dataDir))));
const client = new Client({
  intents: [GatewayIntentBits.Guilds],
  allowedMentions: { parse: [] },
});

const command = new SlashCommandBuilder()
  .setName('game-poll')
  .setDescription('Post Discord polls for published LanNexus games, grouped by game type.')
  .addIntegerOption(option => option
    .setName('hours').setDescription('How long to accept votes (default: 1 hour)')
    .setMinValue(1).setMaxValue(768));

let publishingPolls = false;

async function createGamePolls(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!interaction.appPermissions.has(PermissionFlagsBits.SendPolls)) {
    await interaction.editReply('Give the bot **Send Polls** permission in this channel, then try again.');
    return;
  }
  const channel = interaction.channel ?? await client.channels.fetch(interaction.channelId);
  if (!channel?.isSendable()) {
    await interaction.editReply('Game polls cannot be posted in this channel.');
    return;
  }

  let games: PublishedGame[];
  try {
    games = await listPublishedGames(apiUrl);
  } catch (error) {
    console.error('Failed to load published games:', error);
    await interaction.editReply('Could not load the published games from LanNexus. Try again shortly.');
    return;
  }
  if (games.length === 0) {
    await interaction.editReply('There are no published games in LanNexus yet.');
    return;
  }
  let icons: ReadonlyMap<string, string> = new Map();
  try {
    icons = await resolveGameIcons(games, apiUrl, client.rest, interaction.applicationId);
  } catch {
    console.warn('Could not load Discord application emoji; posting polls as text.');
  }

  const polls = buildGamePolls(games, interaction.options.getInteger('hours') ?? 1, icons);
  let posted = 0;
  for (const poll of polls) {
    try {
      try {
        await channel.send({ poll });
      } catch (error) {
        const rejectedEmoji = error instanceof DiscordAPIError && (
          error.code === 10014 || (error.code === 50035 && /emoji/i.test(JSON.stringify(error.rawError)))
        );
        if (!rejectedEmoji || !poll.answers.some(answer => answer.emoji)) throw error;
        console.warn('Discord rejected an icon on a poll answer; posting that poll as text.');
        await channel.send({ poll: { ...poll, answers: poll.answers.map(({ text }) => ({ text })) } });
      }
      posted++;
    } catch (error) {
      console.error('Failed to post a Discord game poll:', error);
      await interaction.editReply(`Discord did not confirm all the polls. ${posted} of ${polls.length} confirmed; check the channel before retrying.`);
      return;
    }
  }
  await interaction.editReply(`Posted ${posted} ${posted === 1 ? 'poll' : 'polls'} for ${games.length} published games.`);
}

async function handlePollComponent(interaction: ButtonInteraction | StringSelectMenuInteraction) {
  const match = /^game-poll:([a-f0-9-]{36}):(vote|results|select):(\d+)$/.exec(interaction.customId);
  if (!match?.[1] || !interaction.guildId) return;
  const poll = store.get(match[1], interaction.guildId);
  if (!poll) {
    await interaction.reply({ content: 'This poll is no longer available.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.isStringSelectMenu() && match[2] === 'select') {
    const index = Number(interaction.values[0]);
    const game = poll.games[index];
    const content = game && store.vote(poll, interaction.user.id, index)
      ? `Vote saved: ${escapeMarkdown(gameLabel(game, index))}`
      : 'This vote could not be accepted. The poll may have closed.';
    await interaction.update({ content, embeds: [], components: [] });
    return;
  }

  if (!interaction.isButton() || match[2] === 'select') return;
  const page = Number(match[3]);
  const message = match[2] === 'vote' ? ballotMessage(poll, page) : resultsMessage(store, poll, page);
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(message);
  } else {
    await interaction.reply({ ...message, flags: MessageFlags.Ephemeral });
  }
}

client.on(Events.InteractionCreate, async interaction => {
  const serverId = interaction.guildId;
  if (!serverId || serverId !== guildId || !interaction.isRepliable()) return;
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === command.name) {
      if (publishingPolls) {
        await interaction.reply({ content: 'Game polls are already being published. Try again shortly.', flags: MessageFlags.Ephemeral });
        return;
      }
      publishingPolls = true;
      try {
        await createGamePolls(interaction);
      } finally {
        publishingPolls = false;
      }
    } else if ((interaction.isButton() || interaction.isStringSelectMenu())
      && interaction.customId.startsWith('game-poll:')) {
      await handlePollComponent(interaction);
    }
  } catch (error) {
    console.error('Game poll interaction failed:', error);
    const content = 'Something went wrong with the game poll. Try again shortly.';
    try {
      if (interaction.deferred) {
        await interaction.editReply(content);
      } else if (!interaction.replied) {
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
    } catch (replyError) {
      console.error('Failed to report the interaction error:', replyError);
    }
  }
});

client.once(Events.ClientReady, async ready => {
  try {
    await ready.application.commands.create(command.toJSON(), guildId);
    console.log(`Registered /game-poll in Discord server ${guildId} as ${ready.user.tag}`);
  } catch (error) {
    console.error('Failed to register /game-poll:', error);
    ready.destroy();
    process.exitCode = 1;
  }
});

client.on(Events.Error, error => console.error('Discord client error:', error));
await client.login(token);
