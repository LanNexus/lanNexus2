import { z } from 'zod';

const gamePage = z.object({
  items: z.array(z.object({
    id: z.string().min(1),
    name: z.string().trim(),
    status: z.literal('Published'),
    type: z.string().trim(),
    storedType: z.string().trim().optional(),
    icon: z.string().nullish(),
  })),
  meta: z.object({
    page: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }),
});

export interface PublishedGame {
  name: string;
  type: string;
  icon?: string | null;
}

export async function listPublishedGames(apiUrl: URL): Promise<PublishedGame[]> {
  const url = new URL(`${apiUrl.href.replace(/\/+$/, '')}/games`);
  url.searchParams.set('status', 'Published');
  url.searchParams.set('perPage', '100');

  const games = new Map<string, PublishedGame>();
  const signal = AbortSignal.timeout(15_000);
  let totalPages = 1;
  let total: number | undefined;

  for (let page = 1; page <= totalPages; page++) {
    url.searchParams.set('page', String(page));
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`LanNexus returned HTTP ${response.status}`);

    const result = gamePage.parse(await response.json());
    total ??= result.meta.total;
    totalPages = result.meta.totalPages;
    if (result.meta.page !== page || result.meta.total !== total || totalPages !== Math.ceil(total / 100)) {
      throw new Error('LanNexus game listing changed while loading');
    }
    for (const game of result.items) {
      games.set(game.id, {
        name: game.name || 'Unnamed game',
        type: game.storedType ?? game.type,
        icon: game.icon ?? null,
      });
    }
  }

  if (games.size !== total) throw new Error('LanNexus returned an incomplete game listing');
  return [...games.values()].sort((a, b) => a.name.localeCompare(b.name));
}
