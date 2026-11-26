import { z } from 'zod';

export const MAX_LIBRARY_FILES = 256;
export const LIBRARY_FILE_PATH = /^library-files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip$(?![\s\S])/;

const nonblank = (max: number) => z.string().min(1).max(max)
  .refine((value) => value.trim().length > 0, 'Must not be blank');

export const libraryFileSchema = z.object({
  path: z.string().regex(LIBRARY_FILE_PATH),
  name: nonblank(255),
  description: nonblank(10000),
  os: z.enum(['windows', 'linux', 'macos', 'any']),
  originalFilename: z.string().min(1).max(255)
    .refine((value) => !/[\/\\\x00-\x1f\x7f-\x9f]/.test(value) && /\.zip$/i.test(value),
      'Must be a ZIP basename without control characters'),
  size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

// Reject excessive lists before Zod visits each descriptor.
export const libraryFilesSchema = z.unknown().superRefine((value, ctx) => {
  if (typeof value !== 'object' || value === null) return;
  const items = (value as Record<string, unknown>).items;
  if (Array.isArray(items) && items.length > MAX_LIBRARY_FILES) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Too many library files', fatal: true });
  }
}).pipe(z.object({
  version: z.literal(1),
  items: z.array(libraryFileSchema).max(MAX_LIBRARY_FILES),
}).strict().superRefine((value, ctx) => {
  const paths = new Set<string>();
  for (const item of value.items) {
    if (paths.has(item.path)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Duplicate library file path' });
    }
    paths.add(item.path);
  }
}));

export type LibraryFiles = z.infer<typeof libraryFilesSchema>;
