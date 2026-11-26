import { authenticate } from '@/middleware/auth';
import { ingestUpload } from '@/middleware/ingestion';
import { validate } from '@/middleware/validate';
import { authorize } from '@/shared/permissions/authorize';
import { role, ROLES } from '@/shared/permissions';
import { createAsyncRouter } from '@/shared/utils/async-handler';
import { createLibraryFile, downloadLibraryFile, listLibraryFiles } from '@/modules/library-files/library-files.controller';
import { LIBRARY_FILES_DIR, parseLibraryFileUpload } from '@/modules/library-files/library-files.upload';
import { libraryFileIdSchema, listLibraryFilesSchema } from '@/modules/library-files/library-files.validation';

export const libraryFilesRouter = createAsyncRouter();
libraryFilesRouter.get('/', validate(listLibraryFilesSchema, 'query'), listLibraryFiles);
libraryFilesRouter.post('/', authenticate, authorize(role(ROLES.ADMIN)),
  ingestUpload({ directory: LIBRARY_FILES_DIR, maxBytes: null }, parseLibraryFileUpload, createLibraryFile));
libraryFilesRouter.get('/:id/download', validate(libraryFileIdSchema, 'params'), downloadLibraryFile);
