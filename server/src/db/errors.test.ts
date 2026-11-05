import { describe, expect, it } from 'bun:test';
import { isUniqueConstraintError } from './errors';

describe('isUniqueConstraintError', () => {
  it('recognizes a SQLite error by its extended code', () => {
    const err = new Error('UNIQUE constraint failed: users.email') as Error & { code?: string };
    err.code = 'SQLITE_CONSTRAINT_UNIQUE';
    expect(isUniqueConstraintError(err)).toBe(true);
  });

  it('recognizes a unique violation by message even without a code', () => {
    expect(isUniqueConstraintError(new Error('UNIQUE constraint failed: repos.base_url'))).toBe(true);
  });

  it('matches the message case-insensitively', () => {
    expect(isUniqueConstraintError(new Error('unique constraint failed: users.email'))).toBe(true);
  });

  it('matches the message anywhere in a longer error string', () => {
    expect(isUniqueConstraintError(new Error('insert into users failed: UNIQUE constraint failed'))).toBe(
      true,
    );
  });

  it('recognizes a plain object carrying the extended code', () => {
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_UNIQUE' })).toBe(true);
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_UNIQUE', message: 'anything' })).toBe(true);
  });

  it('recognizes a plain object carrying the message', () => {
    expect(isUniqueConstraintError({ message: 'UNIQUE constraint failed: users.email' })).toBe(true);
  });

  it('ignores other SQLite constraint codes', () => {
    const otherCodes = [
      'SQLITE_CONSTRAINT_FOREIGNKEY',
      'SQLITE_CONSTRAINT_NOTNULL',
      'SQLITE_CONSTRAINT_PRIMARYKEY',
      'SQLITE_CONSTRAINT_CHECK',
      'SQLITE_CONSTRAINT_TRIGGER',
      'SQLITE_CONSTRAINT',
      'sqlite_constraint_unique',
      'ERR_SQLITE_CONSTRAINT_UNIQUE',
    ];
    for (const code of otherCodes) {
      expect(isUniqueConstraintError({ code, message: 'some other failure' })).toBe(false);
    }
  });

  it('ignores unrelated errors', () => {
    expect(isUniqueConstraintError(new Error('something else went wrong'))).toBe(false);
    expect(isUniqueConstraintError({ code: 'SQLITE_BUSY', message: 'database is locked' })).toBe(false);
    expect(isUniqueConstraintError({ message: 'NOT NULL constraint failed: users.email' })).toBe(false);
    expect(isUniqueConstraintError({ message: 'FOREIGN KEY constraint failed' })).toBe(false);
  });

  it('returns false for null, undefined, and primitives', () => {
    expect(isUniqueConstraintError(null)).toBe(false);
    expect(isUniqueConstraintError(undefined)).toBe(false);
    expect(isUniqueConstraintError('UNIQUE constraint failed: users.email')).toBe(false);
    expect(isUniqueConstraintError(42)).toBe(false);
    expect(isUniqueConstraintError(true)).toBe(false);
  });

  it('returns false for objects without a matching code or message', () => {
    expect(isUniqueConstraintError({})).toBe(false);
    expect(isUniqueConstraintError({ code: 'ERR_OTHER' })).toBe(false);
    expect(isUniqueConstraintError([])).toBe(false);
    expect(isUniqueConstraintError(/UNIQUE constraint failed/)).toBe(false);
  });
});
