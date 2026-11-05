import { describe, it, expect } from 'bun:test';
import { archiveUrlToPath, UPLOAD_ARCHIVE_BASE_URL } from './upload';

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
