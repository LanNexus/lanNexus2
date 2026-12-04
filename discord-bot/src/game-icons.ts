import {
  Routes, type REST, type RESTGetAPIApplicationEmojisResult, type RESTPostAPIApplicationEmojiResult,
} from 'discord.js';
import sharp from 'sharp';
import type { PublishedGame } from './games';

const maxIconBytes = 5 * 1024 * 1024;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

async function loadEmojiImage(url: URL, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal, redirect: 'error' });
  const mediaType = response.headers.get('content-type')?.split(';')[0] ?? '';
  if (!response.ok || !response.body || !imageTypes.has(mediaType)
    || Number(response.headers.get('content-length')) > maxIconBytes) {
    await response.body?.cancel();
    throw new Error('Invalid game icon response');
  }

  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxIconBytes) throw new Error('Game icon exceeds 5 MiB');
    chunks.push(chunk);
  }

  const image = await sharp(Buffer.concat(chunks), { limitInputPixels: 16_000_000 })
    .rotate()
    .resize(128, 128, { fit: 'contain', background: '#00000000' })
    .png()
    .timeout({ seconds: 3 })
    .toBuffer();
  return `data:image/png;base64,${image.toString('base64')}`;
}

export async function resolveGameIcons(
  games: PublishedGame[], apiUrl: URL, rest: REST, applicationId: string,
): Promise<Map<string, string>> {
  const sources = new Map<string, URL>();
  for (const { icon } of games) {
    if (!icon) continue;
    const url = URL.parse(icon, apiUrl.origin);
    if (url?.origin === apiUrl.origin && !url.username && !url.password && url.pathname.startsWith('/uploads/games/')) {
      url.hash = '';
      sources.set(icon, url);
    }
  }
  const icons = new Map<string, string>();
  if (sources.size === 0) return icons;

  const signal = AbortSignal.timeout(20_000);
  const route = Routes.applicationEmojis(applicationId);
  const { items } = await rest.get(route, { signal }) as RESTGetAPIApplicationEmojisResult;
  const existing = new Map(items.map(emoji => [emoji.name, emoji.id]));
  const pending = new Map<string, { url: URL; icons: string[] }>();
  for (const [icon, url] of sources) {
    const hash = new Bun.CryptoHasher('sha256').update(url.href).digest('hex');
    const name = `game_${hash.slice(0, 27)}`;
    const id = existing.get(name);
    if (id) {
      icons.set(icon, `${name}:${id}`);
    } else {
      const group = pending.get(name) ?? { url, icons: [] };
      group.icons.push(icon);
      pending.set(name, group);
    }
  }

  const queue = pending.entries();
  let skipped = 0;
  const worker = async () => {
    for (const [name, source] of queue) {
      if (signal.aborted) return;
      try {
        const image = await loadEmojiImage(source.url, signal);
        signal.throwIfAborted();
        const emoji = await rest.post(route, { body: { name, image }, signal }) as RESTPostAPIApplicationEmojiResult;
        if (emoji.id) {
          for (const icon of source.icons) icons.set(icon, `${name}:${emoji.id}`);
        }
      } catch {
        skipped++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pending.size) }, worker));
  if (skipped || signal.aborted) console.warn('Some LanNexus game icons could not be prepared for Discord.');
  return icons;
}
