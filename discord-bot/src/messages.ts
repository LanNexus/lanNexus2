import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, StringSelectMenuBuilder,
} from 'discord.js';
import type { Poll, PollStore } from './polls';

type View = 'vote' | 'results';

function button(poll: Poll, action: View, page: number, label: string, disabled = false) {
  return new ButtonBuilder().setCustomId(`game-poll:${poll.id}:${action}:${page}`)
    .setStyle(ButtonStyle.Secondary).setLabel(label).setDisabled(disabled);
}

export function pollMessage(poll: Poll) {
  const timestamp = Math.ceil(poll.closesAt / 1000);
  return {
    content: `**What should we play?**\n${poll.games.length} games. Choose one; you can change your vote until <t:${timestamp}:F>.`,
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      button(poll, 'vote', 0, 'Vote'), button(poll, 'results', 0, 'Results'),
    )],
  };
}

function pageButtons(poll: Poll, view: View, page: number, pageCount: number) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    button(poll, view, Math.max(0, page - 1), 'Previous', page === 0),
    button(poll, view, Math.min(pageCount - 1, page + 1), 'Next', page === pageCount - 1),
  );
}

export function gameLabel(name: string, index: number) {
  const label = `${index + 1}. ${name.replace(/\s+/g, ' ')}`;
  return label.length > 100 ? `${label.slice(0, 99).toWellFormed()}…` : label;
}

export function ballotMessage(poll: Poll, requestedPage: number) {
  if (Date.now() >= poll.closesAt) {
    return { content: 'Voting has closed. Use Results on the poll to see the final tally.', embeds: [], components: [] };
  }

  const pageSize = 25;
  const pageCount = Math.ceil(poll.games.length / pageSize);
  const page = Math.min(requestedPage, pageCount - 1);
  const start = page * pageSize;
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`game-poll:${poll.id}:select:${page}`)
    .setPlaceholder('Pick a game')
    .addOptions(poll.games.slice(start, start + pageSize).map((name, offset) => ({
      label: gameLabel(name, start + offset), value: String(start + offset),
    })));
  return {
    content: `Choose a game (page ${page + 1} of ${pageCount}).`,
    embeds: [],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
      ...(pageCount > 1 ? [pageButtons(poll, 'vote', page, pageCount)] : []),
    ],
  };
}

export function resultsMessage(store: PollStore, poll: Poll, requestedPage: number) {
  const results = store.results(poll);
  const total = results.reduce((sum, result) => sum + result.votes, 0);
  const pageSize = 15;
  const pageCount = Math.ceil(results.length / pageSize);
  const page = Math.min(requestedPage, pageCount - 1);
  const lines = results.slice(page * pageSize, (page + 1) * pageSize).map(
    ({ name, index, votes }) => `${escapeMarkdown(gameLabel(name, index))} — ${votes}`,
  );
  return {
    content: '',
    embeds: [new EmbedBuilder()
      .setTitle(Date.now() >= poll.closesAt ? 'Final results' : 'Current results')
      .setDescription(lines.join('\n'))
      .setFooter({ text: `${total} ${total === 1 ? 'vote' : 'votes'} · Page ${page + 1} of ${pageCount}` })],
    components: pageCount > 1 ? [pageButtons(poll, 'results', page, pageCount)] : [],
  };
}
