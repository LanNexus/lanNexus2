import { z } from 'zod';
import { gameLibraryFilesParamsSchema, serverLibraryFilesParamsSchema } from '@/modules/library-files/library-file-links.validation';
import { isBrowsableZipPath } from '@/modules/library-files/library-files.zip';

export const libraryFileOsSchema = z.enum(['windows', 'linux', 'macos', 'any']);
const positiveId = z.number().int().positive().safe();
const folderIdField = z.union([
  positiveId,
  z.string().regex(/^\d+$/).transform(Number).pipe(positiveId),
  z.null(),
  z.literal('null').transform(() => null),
]);
const distributionFlag = z.union([
  z.boolean(),
  z.literal('true').transform(() => true),
  z.literal('false').transform(() => false),
]);

export function parseLibrarySourceUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export const createLibraryFileSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().min(1).max(10_000),
  os: libraryFileOsSchema,
  folderId: folderIdField.optional(),
  notForDistribution: distributionFlag.optional(),
}).strict();

export const updateLibraryFileSchema = createLibraryFileSchema.partial();

export const importLibraryFileSchema = createLibraryFileSchema.extend({
  sourceUrl: z.string().trim().min(1).max(8192).refine(
    value => parseLibrarySourceUrl(value) !== null,
    'Enter an HTTP or HTTPS download URL without credentials',
  ),
  name: createLibraryFileSchema.shape.name.optional(),
  description: createLibraryFileSchema.shape.description.optional(),
  os: libraryFileOsSchema.default('any'),
});
export type ImportLibraryFileInput = z.infer<typeof importLibraryFileSchema>;

export const listLibraryFilesSchema = z.object({
  page: z.coerce.number().int().positive().max(1_000_000).optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().trim().max(255).optional(),
  os: libraryFileOsSchema.optional(),
  gameId: gameLibraryFilesParamsSchema.shape.id.optional(),
  serverId: serverLibraryFilesParamsSchema.shape.id.optional(),
  folderId: z.string().regex(/^\d+$/).transform(Number).pipe(positiveId).optional(),
}).strict();

export const libraryFileIdSchema = z.object({
  id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const folderName = z.string().trim().min(1).max(80);
export const createLibraryFolderSchema = z.object({
  name: folderName,
  parentId: positiveId.nullable().default(null),
}).strict();
export const renameLibraryFolderSchema = z.object({ name: folderName }).strict();
export const importLibraryFoldersSchema = z.object({
  folders: z.array(z.object({
    name: folderName,
    fileIds: z.array(positiveId).max(10_000),
  }).strict()).min(1).max(500),
}).strict();
export type CreateLibraryFolderInput = z.infer<typeof createLibraryFolderSchema>;
export type ImportLibraryFoldersInput = z.infer<typeof importLibraryFoldersSchema>;

export type CreateLibraryFileInput = z.infer<typeof createLibraryFileSchema>;
export type ListLibraryFilesQuery = z.infer<typeof listLibraryFilesSchema>;
export type LibraryFileIdParams = z.infer<typeof libraryFileIdSchema>;

export const browseLibraryZipSchema = listLibraryFilesSchema.pick({ page: true, perPage: true }).extend({
  path: z.string().refine(value => value === '' || isBrowsableZipPath(value), 'Invalid ZIP folder path').default(''),
}).strict();
export type BrowseLibraryZipQuery = z.infer<typeof browseLibraryZipSchema>;
