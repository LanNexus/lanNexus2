import { describe, expect, it } from 'bun:test';
import { createLibraryFileSchema, libraryFileIdSchema, listLibraryFilesSchema } from './library-files.validation';

describe('library file metadata', () => {
  const valid = { name: ' Tools ', description: ' Downloads ', os: 'any' };

  it('trims required plain-text metadata', () => {
    expect(createLibraryFileSchema.parse(valid)).toEqual({ name: 'Tools', description: 'Downloads', os: 'any' });
    expect(createLibraryFileSchema.parse({ ...valid, description: '<b>plain text</b>' }).description).toBe('<b>plain text</b>');
  });

  it('rejects extra, repeated, missing, blank, oversized and invalid metadata', () => {
    for (const body of [
      { ...valid, extra: 'no' }, { ...valid, name: ['a', 'b'] }, { name: 'Tools', os: 'any' },
      { ...valid, name: '   ' }, { ...valid, name: 'x'.repeat(256) },
      { ...valid, description: 'x'.repeat(10_001) }, { ...valid, os: 'bsd' },
    ]) expect(createLibraryFileSchema.safeParse(body).success).toBe(false);
  });

  it('bounds public queries and IDs', () => {
    for (const query of [{ page: '1000001' }, { perPage: '101' }, { search: 'x'.repeat(256) }, { os: 'other' }]) {
      expect(listLibraryFilesSchema.safeParse(query).success).toBe(false);
    }
    expect(listLibraryFilesSchema.parse({ page: '2', perPage: '10', os: 'linux' })).toEqual({ page: 2, perPage: 10, os: 'linux' });
    expect(libraryFileIdSchema.safeParse({ id: '1oops' }).success).toBe(false);
  });

});
