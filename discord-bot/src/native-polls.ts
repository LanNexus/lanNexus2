import type { PollData } from 'discord.js';
import type { PublishedGame } from './games';

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1).toWellFormed()}…` : text;
}

export function buildGamePolls(
  games: PublishedGame[], duration: number, icons: ReadonlyMap<string, string> = new Map(),
): PollData[] {
  const groups = new Map<string, { title: string; games: PublishedGame[] }>();
  for (const game of games) {
    const title = game.type.trim().replace(/\s+/g, ' ') || 'Other';
    const key = title.toLowerCase();
    const group = groups.get(key) ?? { title, games: [] };
    group.games.push(game);
    groups.set(key, group);
  }

  const polls: PollData[] = [];
  const sortedGroups = [...groups.values()].sort((a, b) => a.title.localeCompare(b.title));
  for (const group of sortedGroups) {
    const { title, games } = group;
    const parts = Math.ceil(games.length / 10);
    for (let part = 0; part < parts; part++) {
      const first = Math.floor(part * games.length / parts);
      const last = Math.floor((part + 1) * games.length / parts);
      const choices = games.slice(first, last).map(game => ({
        name: game.name.replace(/\s+/g, ' '),
        emoji: game.icon ? icons.get(game.icon) : undefined,
      }));
      let labels = choices.map(({ name }) => truncate(name, 55));
      if (new Set(labels).size < labels.length) {
        labels = choices.map(({ name }, index) => truncate(`${index + 1}. ${name}`, 55));
      }
      const answers = choices.map(({ emoji }, index) => ({ text: labels[index]!, emoji }));
      if (answers.length === 1) answers.push({ text: 'Skip this category', emoji: undefined });
      const suffix = parts > 1 ? ` (${part + 1}/${parts})` : '';
      polls.push({
        question: { text: `${truncate(`What should we play? — ${title}`, 300 - suffix.length)}${suffix}` },
        answers,
        duration,
        allowMultiselect: true,
      });
    }
  }
  return polls;
}
