import { describe, it, expect } from 'bun:test';
import {
  imageUrlToPath,
  archiveUrlToPath,
  serverArchiveUrlToPath,
  serverConfigUrlToPath,
  UPLOAD_ARCHIVE_BASE_URL,
  UPLOAD_SERVER_ARCHIVE_BASE_URL,
  UPLOAD_SERVER_CONFIG_BASE_URL,
} from './upload';

describe('strict image URL resolution', () => {
  it('accepts supported local image formats', () => {
    for (const extension of ['jpg', 'jpeg', 'png', 'webp', 'gif', 'PNG']) {
      expect(imageUrlToPath(`/uploads/games/test-123.${extension}`)?.endsWith(`test-123.${extension}`)).toBe(true);
    }
  });

  it('rejects aliases, traversal, nested files, and non-images as deletion targets', () => {
    for (const url of [
      'https://example.test/uploads/games/test.png',
      '//example.test/uploads/games/test.png',
      '/uploads/games/../test.png', '/uploads/games/%2e%2e/test.png',
      '/uploads/games/nested/test.png', '/uploads/games/test.png?x=1',
      '/uploads/games/test.png#fragment', '/uploads//games/test.png',
      '/uploads/games/test.svg', '/uploads/games/archives/test.zip',
      '/uploads/games/test\\name.png', '/uploads/games/test.png\n',
    ]) expect({ url, path: imageUrlToPath(url) }).toEqual({ url, path: null });
  });
});

describe('archiveUrlToPath', () => {
  it('resolves a valid archive URL to a filesystem path', () => {
    const url = `${UPLOAD_ARCHIVE_BASE_URL}/abc-123.zip`;
    const resolved = archiveUrlToPath(url);
    expect(resolved).not.toBeNull();
    expect(resolved).toContain('archives');
    expect(resolved!.endsWith('abc-123.zip')).toBe(true);
  });

  it('returns null for non-archive URLs', () => {
    expect(archiveUrlToPath('/uploads/games/abc-123.zip')).toBeNull();
  });

  it('returns null for external URLs', () => {
    expect(archiveUrlToPath('https://evil.com/malware.zip')).toBeNull();
  });

  it('returns null for path traversal attempts', () => {
    expect(archiveUrlToPath(`${UPLOAD_ARCHIVE_BASE_URL}/../../../etc/passwd.zip`)).toBeNull();
  });

  it('returns null for non-zip extensions', () => {
    expect(archiveUrlToPath(`${UPLOAD_ARCHIVE_BASE_URL}/abc-123.html`)).toBeNull();
  });

  it('returns null for URLs with special characters in filename', () => {
    expect(archiveUrlToPath(`${UPLOAD_ARCHIVE_BASE_URL}/abc<>.zip`)).toBeNull();
    expect(archiveUrlToPath(`${UPLOAD_ARCHIVE_BASE_URL}/abc test.zip`)).toBeNull();
  });
});

describe('serverArchiveUrlToPath', () => {
  it('resolves a valid server archive URL to a filesystem path', () => {
    const url = `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/6f9619ff-8b86-d011-b42d-00c04fc964ff.zip`;
    const resolved = serverArchiveUrlToPath(url);
    expect(resolved).not.toBeNull();
    expect(resolved).toContain('servers');
    expect(resolved).toContain('archives');
    expect(resolved!.endsWith('6f9619ff-8b86-d011-b42d-00c04fc964ff.zip')).toBe(true);
  });

  it('returns null for a game archive path', () => {
    expect(serverArchiveUrlToPath(`${UPLOAD_ARCHIVE_BASE_URL}/abc-123.zip`)).toBeNull();
  });

  it('returns null for a server config path', () => {
    expect(serverArchiveUrlToPath(`${UPLOAD_SERVER_CONFIG_BASE_URL}/abc-123.zip`)).toBeNull();
  });

  it('returns null for path traversal attempts', () => {
    expect(
      serverArchiveUrlToPath(`${UPLOAD_SERVER_ARCHIVE_BASE_URL}/../../../etc/passwd.zip`),
    ).toBeNull();
  });

  it('returns null for non-zip extensions', () => {
    expect(serverArchiveUrlToPath(`${UPLOAD_SERVER_ARCHIVE_BASE_URL}/abc-123.tar`)).toBeNull();
  });

  it('returns null for external URLs', () => {
    expect(serverArchiveUrlToPath('https://evil.com/malware.zip')).toBeNull();
  });
});

describe('serverConfigUrlToPath', () => {
  it('resolves a UUID filename with an extension', () => {
    const url = `${UPLOAD_SERVER_CONFIG_BASE_URL}/6f9619ff-8b86-d011-b42d-00c04fc964ff.cfg`;
    const resolved = serverConfigUrlToPath(url);
    expect(resolved).not.toBeNull();
    expect(resolved).toContain('configs');
    expect(resolved!.endsWith('6f9619ff-8b86-d011-b42d-00c04fc964ff.cfg')).toBe(true);
  });

  it('resolves a filename without an extension', () => {
    const resolved = serverConfigUrlToPath(`${UPLOAD_SERVER_CONFIG_BASE_URL}/abc-123`);
    expect(resolved).not.toBeNull();
    expect(resolved!.endsWith('abc-123')).toBe(true);
  });

  it('returns null for dot segments', () => {
    expect(serverConfigUrlToPath(`${UPLOAD_SERVER_CONFIG_BASE_URL}/..`)).toBeNull();
    expect(serverConfigUrlToPath(`${UPLOAD_SERVER_CONFIG_BASE_URL}/../archives/abc.zip`)).toBeNull();
  });

  it('returns null for nested paths', () => {
    expect(serverConfigUrlToPath(`${UPLOAD_SERVER_CONFIG_BASE_URL}/nested/abc.cfg`)).toBeNull();
  });

  it('returns null for unknown prefixes', () => {
    expect(serverConfigUrlToPath('/uploads/games/abc.cfg')).toBeNull();
    expect(serverConfigUrlToPath(`${UPLOAD_SERVER_ARCHIVE_BASE_URL}/abc.cfg`)).toBeNull();
  });

  it('returns null for external URLs', () => {
    expect(serverConfigUrlToPath('https://evil.com/abc.cfg')).toBeNull();
  });
});
