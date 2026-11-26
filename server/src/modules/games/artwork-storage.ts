import path from 'node:path';
import crypto from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { UPLOAD_DIR, UPLOAD_BASE_URL } from '@/middleware/upload';
import { BadRequestError, BadGatewayError } from '@/shared/errors';
import { safeFetch, streamResponseToFile } from '@/modules/repos/importer/remote-fetch';

export const ARTWORK_FIELDS = ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;
export const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;
export interface ArtworkOptions {
  directory?: string;
  baseUrl?: string;
  signal?: AbortSignal;
  maxBytes?: number;
}

export function rasterExtension(bytes: Uint8Array): string | null {
  const b = Buffer.from(bytes);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png';
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return '.jpg';
  if (b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString())) return '.gif';
  if (b.length >= 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return '.webp';
  return null;
}

/** DNS is checked on every redirect; resolution is not pinned to the fetch connection. */
export async function downloadArtwork(raw: string, options: ArtworkOptions = {}) {
  const signal = AbortSignal.any([AbortSignal.timeout(15_000), ...(options.signal ? [options.signal] : [])]);
  const directory = options.directory ?? UPLOAD_DIR;
  await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `${crypto.randomUUID()}.part`);
  let destination = temporary;
  let response: Response | undefined;
  try {
    response = await safeFetch(raw, { timeoutMs: 15_000, denyPrivate: true, signal, accept: 'image/png,image/jpeg,image/gif,image/webp' });
    if (!response.ok) throw new BadGatewayError('Artwork download failed');
    await streamResponseToFile(response, temporary, Math.min(options.maxBytes ?? MAX_ARTWORK_BYTES, MAX_ARTWORK_BYTES));
    signal.throwIfAborted();
    const ext = rasterExtension(new Uint8Array(await Bun.file(temporary).slice(0, 12).arrayBuffer()));
    if (!ext) throw new BadRequestError('Artwork must be a PNG, JPEG, GIF, or WebP image');
    destination = temporary.slice(0, -5) + ext;
    await rename(temporary, destination);
    signal.throwIfAborted();
    return { url: `${options.baseUrl ?? UPLOAD_BASE_URL}/${path.basename(destination)}`, path: destination, size: Bun.file(destination).size };
  } catch (error) {
    await response?.body?.cancel().catch(() => {});
    await Promise.allSettled([temporary, destination].map(file => rm(file, { force: true })));
    throw error;
  }
}

export async function removeArtwork(files: string[]): Promise<void> {
  await Promise.allSettled(files.map(file => rm(file, { force: true })));
}

/** Preserve omission and explicit null; only absolute remote artwork is localized. */
export async function localizeArtwork<T extends object>(input: T, options: ArtworkOptions = {}) {
  const values = { ...input } as T & Partial<Record<typeof ARTWORK_FIELDS[number], string | null>>;
  const files: string[] = [];
  const downloaded = new Map<string, string>();
  try {
    for (const field of ARTWORK_FIELDS) {
      const value = values[field];
      if (value === undefined || value === null) continue;
      if (/^\/uploads\/games\/[a-zA-Z0-9._-]+$/.test(value)) continue;
      if (!/^https?:\/\//i.test(value)) throw new BadRequestError('Artwork must be a local upload or an HTTP(S) URL');
      let url = downloaded.get(value);
      if (!url) {
        const result = await downloadArtwork(value, options);
        url = result.url;
        downloaded.set(value, url);
        files.push(result.path);
      }
      values[field] = url;
    }
    return { values, files };
  } catch (error) {
    await removeArtwork(files);
    throw error;
  }
}
