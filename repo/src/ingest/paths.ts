const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

/**
 * Validate a zip entry name before it is used for extraction. Rejects absolute
 * paths, backslashes, drive letters, NUL bytes, and dot segments (zip-slip).
 */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.includes('\0')) return false;
  if (name.startsWith('/') || name.startsWith('\\')) return false;
  if (name.includes('\\')) return false;
  if (/^[A-Za-z]:/.test(name)) return false;
  const segments = name.split('/');
  return !segments.some((segment) => segment === '..' || segment === '.');
}
