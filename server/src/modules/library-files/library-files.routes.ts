import { authenticate } from '@/middleware/auth';
import { ingestUpload } from '@/middleware/ingestion';
import { validate } from '@/middleware/validate';
import { authorize } from '@/shared/permissions/authorize';
import { role, ROLES } from '@/shared/permissions';
import { createAsyncRouter } from '@/shared/utils/async-handler';
import { optionalLibraryViewer } from '@/modules/library-files/library-files.access';
import { countUnlinkedLibraryFiles, createLibraryFile, deleteLibraryFile, deleteUnlinkedLibraryFiles, downloadLibraryFile, getLibraryFile, getLibraryFileContents, getLibraryFileIcon, importLibraryFile, listLibraryFileFilterOptions, listLibraryFiles, updateLibraryFile } from '@/modules/library-files/library-files.controller';
import { createLibraryFolder, deleteLibraryFolder, importLibraryFolders, listLibraryFolders, renameLibraryFolder } from '@/modules/library-files/library-folders.controller';
import { LIBRARY_FILES_DIR, parseLibraryFileUpload } from '@/modules/library-files/library-files.upload';
import {
  browseLibraryZipSchema, createLibraryFolderSchema, importLibraryFileSchema, importLibraryFoldersSchema, libraryFileIdSchema, listLibraryFilesSchema, renameLibraryFolderSchema,
} from '@/modules/library-files/library-files.validation';

export const libraryFilesRouter = createAsyncRouter();
const adminOnly = authorize(role(ROLES.ADMIN));
libraryFilesRouter.get('/', optionalLibraryViewer, validate(listLibraryFilesSchema, 'query'), listLibraryFiles);
libraryFilesRouter.get('/filter-options', optionalLibraryViewer, listLibraryFileFilterOptions);
libraryFilesRouter.get('/folders', listLibraryFolders);
libraryFilesRouter.get('/:id/icon', optionalLibraryViewer, validate(libraryFileIdSchema, 'params'), getLibraryFileIcon);
libraryFilesRouter.post('/folders', authenticate, adminOnly, validate(createLibraryFolderSchema), createLibraryFolder);
libraryFilesRouter.post('/folders/import', authenticate, adminOnly, validate(importLibraryFoldersSchema), importLibraryFolders);
libraryFilesRouter.patch('/folders/:id', authenticate, adminOnly, validate(libraryFileIdSchema, 'params'), validate(renameLibraryFolderSchema), renameLibraryFolder);
libraryFilesRouter.delete('/folders/:id', authenticate, adminOnly, validate(libraryFileIdSchema, 'params'), deleteLibraryFolder);
libraryFilesRouter.get('/unlinked/count', authenticate, adminOnly, countUnlinkedLibraryFiles);
libraryFilesRouter.delete('/unlinked', authenticate, adminOnly, deleteUnlinkedLibraryFiles);
libraryFilesRouter.post('/import', authenticate, adminOnly, validate(importLibraryFileSchema),
  ingestUpload({ directory: LIBRARY_FILES_DIR, maxBytes: null }, null, importLibraryFile));
libraryFilesRouter.get('/:id', authenticate, adminOnly, validate(libraryFileIdSchema, 'params'), getLibraryFile);
libraryFilesRouter.post('/', authenticate, adminOnly,
  ingestUpload({ directory: LIBRARY_FILES_DIR, maxBytes: null }, parseLibraryFileUpload, createLibraryFile));
libraryFilesRouter.patch('/:id', authenticate, adminOnly, validate(libraryFileIdSchema, 'params'),
  ingestUpload({ directory: LIBRARY_FILES_DIR, maxBytes: null }, parseLibraryFileUpload, updateLibraryFile));
libraryFilesRouter.delete('/:id', authenticate, adminOnly, validate(libraryFileIdSchema, 'params'), deleteLibraryFile);
libraryFilesRouter.get('/:id/contents', optionalLibraryViewer, validate(libraryFileIdSchema, 'params'), validate(browseLibraryZipSchema, 'query'), getLibraryFileContents);
libraryFilesRouter.get('/:id/download', validate(libraryFileIdSchema, 'params'), downloadLibraryFile);
