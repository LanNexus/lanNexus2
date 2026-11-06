export const IMAGE_FIELDS = ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

/**
 * A safe image filename is a single path segment with an allowlisted image
 * extension. Used both for zip entry extraction and for request parameters.
 */
export function isSafeImageName(name: string): boolean {
  if (!name || name.startsWith('.')) return false;
  if (name.includes('/') || name.includes('\\')) return false;
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return false;
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * Rewrite a manifest image field (e.g. "images/icon-abc.png") into an absolute
 * URL served by this app. Values that are already absolute or point at another
 * host's /uploads path are preserved verbatim.
 */
export function imageUrl(value: unknown, id: string, publicUrl: string): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;

  if (value.startsWith('images/')) {
    const base = value.slice('images/'.length);
    if (!isSafeImageName(base)) return null;
    return `${publicUrl}/games/${id}/images/${base}`;
  }

  // Preserve relative paths and http(s) URLs from exports, but reject other
  // schemes (javascript:, data:, vbscript:) that could be stored XSS vectors.
  if (value.startsWith('/') || value.startsWith('https://') || value.startsWith('http://')) {
    return value;
  }
  return null;
}

export function mimeTypeFor(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'application/octet-stream';
  }
}
