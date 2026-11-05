export const IMAGE_FIELDS = ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;
export type ImageField = (typeof IMAGE_FIELDS)[number];

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

export function isImageField(key: string): key is ImageField {
  return (IMAGE_FIELDS as readonly string[]).includes(key);
}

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

/**
 * Identify an image by its magic bytes and return the canonical extension.
 * Returns null when the bytes do not match a supported format, so uploads
 * cannot rely on a client-supplied filename or MIME type.
 */
export function sniffImageExtension(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return '.png';
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return '.jpg';
  }

  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return '.gif';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return '.webp';
  }

  return null;
}
