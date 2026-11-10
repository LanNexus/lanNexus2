import { api } from './axios';

// Bump when rendering semantics change so browsers do not reuse old images.
const AVATAR_RENDER_VERSION = '2';

/**
 * Encode avatar options as a base64url JSON string for the `q` parameter.
 */
export function encodeAvatarQ(options: Record<string, unknown>): string {
  const jsonStr = JSON.stringify(options);
  return btoa(jsonStr).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Build a full avatar URL for the given options and format.
 */
export function getAvatarUrl(
  options: Record<string, unknown>,
  format: 'svg' | 'png' = 'svg',
  style = 'avataaars',
): string {
  const q = encodeAvatarQ(options);
  return `/api/v1/avatars/${style}.${format}?q=${q}&v=${AVATAR_RENDER_VERSION}`;
}

/**
 * Fetch avatar image as a blob URL (for direct <img> src).
 */
export async function fetchAvatarBlob(
  options: Record<string, unknown>,
  format: 'svg' | 'png' = 'svg',
  style = 'avataaars',
): Promise<string> {
  const q = encodeAvatarQ(options);
  const { data } = await api.get(`/avatars/${style}.${format}`, {
    params: { q, v: AVATAR_RENDER_VERSION },
    responseType: format === 'svg' ? 'text' : 'blob',
  });

  if (format === 'svg') {
    return URL.createObjectURL(new Blob([data as string], { type: 'image/svg+xml' }));
  }

  return URL.createObjectURL(data as Blob);
}
