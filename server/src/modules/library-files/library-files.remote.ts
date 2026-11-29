import { isIP } from 'node:net';
import contentDisposition from 'content-disposition';
import { env } from '@/config';
import { isPrivateAddress, lookupRemoteAddresses, streamResponseToFile } from '@/modules/repos/importer/remote-fetch';
import { AppError, BadGatewayError, BadRequestError } from '@/shared/errors';
import { parseLibrarySourceUrl } from '@/modules/library-files/library-files.validation';

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maxRedirects = 3;

async function fetchFromPublicHost(url: URL, signal: AbortSignal) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await lookupRemoteAddresses(hostname, signal);
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new BadRequestError('Download URL must resolve to a public address');
  }
  for (const { address, family } of addresses) {
    // Pin the vetted address while preserving virtual hosting and TLS verification.
    const target = new URL(url);
    target.hostname = family === 6 ? `[${address}]` : address;
    try {
      return await fetch(target, {
        headers: { Host: url.host },
        tls: url.protocol === 'https:' && !isIP(hostname) ? { serverName: hostname } : undefined,
        proxy: false,
        redirect: 'manual',
        signal,
      });
    } catch {
      signal.throwIfAborted();
    }
  }
  throw new BadGatewayError('Could not connect to the download URL');
}

function archiveFilename(header: string | null, url: URL) {
  let candidate: string | undefined;
  try {
    if (header) candidate = contentDisposition.parse(header).parameters.filename;
  } catch { /* Invalid upstream header; use the URL path. */ }
  if (!candidate) {
    const basename = url.pathname.split('/').at(-1);
    try { candidate = basename && decodeURIComponent(basename); }
    catch { candidate = basename; }
  }
  const basename = candidate?.split(/[/\\]/).at(-1)?.trim().replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_');
  const stem = basename?.replace(/\.zip$/i, '').replace(/^\.+|\.+$/g, '').trim();
  return stem ? `${Array.from(stem).slice(0, 59).join('')}.zip` : 'download.zip';
}

export async function downloadRemoteLibraryZip(sourceUrl: string, destination: string, signal: AbortSignal) {
  let current = parseLibrarySourceUrl(sourceUrl);
  for (let hop = 0; current && hop <= maxRedirects; hop++) {
    let response: Response | undefined;
    try {
      response = await fetchFromPublicHost(current, signal);
      if (redirectStatuses.has(response.status)) {
        const location = response.headers.get('location');
        if (!location || hop === maxRedirects) throw new BadGatewayError('Download URL did not resolve to a file');
        current = parseLibrarySourceUrl(new URL(location, current).href);
        continue;
      }
      if (response.status !== 200) throw new BadGatewayError(`Download URL returned HTTP ${response.status}`);
      const filename = archiveFilename(response.headers.get('content-disposition'), current);
      await streamResponseToFile(response, destination, env.LIBRARY_URL_IMPORT_MAX_BYTES, undefined, { signal, sourceLabel: 'Download source' });
      return filename;
    } catch (error) {
      if (error instanceof AppError) throw error;
      signal.throwIfAborted();
      throw new BadGatewayError('Could not download the ZIP from the supplied URL');
    } finally {
      await response?.body?.cancel().catch(() => {});
    }
  }
  throw new BadRequestError('Download URL and redirects must use HTTP or HTTPS without credentials');
}
