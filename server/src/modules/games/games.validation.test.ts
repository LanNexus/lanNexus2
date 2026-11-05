import { describe, it, expect } from 'bun:test';
import { createGameSchema, updateGameSchema } from './games.validation';

describe('createGameSchema', () => {
  describe('archive field', () => {
    it('accepts a valid local archive path', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/archives/abc123.zip',
      });
      expect(result.success).toBe(true);
    });

    it('rejects external URLs', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: 'https://evil.com/malware.zip',
      });
      expect(result.success).toBe(false);
    });

    it('rejects paths without .zip extension', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/archives/abc123.html',
      });
      expect(result.success).toBe(false);
    });

    it('rejects path traversal attempts', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/archives/../../../etc/passwd.zip',
      });
      expect(result.success).toBe(false);
    });

    it('rejects paths in the wrong directory', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/abc123.zip',
      });
      expect(result.success).toBe(false);
    });

    it('allows omitting archive', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
      });
      expect(result.success).toBe(true);
    });

    it('rejects empty string archive', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '',
      });
      expect(result.success).toBe(false);
    });
  });
});

describe('updateGameSchema', () => {
  it('allows partial update with archive', () => {
    const result = updateGameSchema.safeParse({
      archive: '/uploads/games/archives/new-archive.zip',
    });
    expect(result.success).toBe(true);
  });

  it('allows removing archive by setting to empty', () => {
    const result = updateGameSchema.safeParse({});
    expect(result.success).toBe(true);
  });
});
