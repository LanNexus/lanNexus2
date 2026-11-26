import { z } from 'zod';

export const libraryFileOsSchema = z.enum(['windows', 'linux', 'macos', 'any']);

export const createLibraryFileSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().min(1).max(10_000),
  os: libraryFileOsSchema,
}).strict();

export const listLibraryFilesSchema = z.object({
  page: z.coerce.number().int().positive().max(1_000_000).optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().trim().max(255).optional(),
  os: libraryFileOsSchema.optional(),
}).strict();

export const libraryFileIdSchema = z.object({
  id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

export type CreateLibraryFileInput = z.infer<typeof createLibraryFileSchema>;
export type ListLibraryFilesQuery = z.infer<typeof listLibraryFilesSchema>;
export type LibraryFileIdParams = z.infer<typeof libraryFileIdSchema>;
