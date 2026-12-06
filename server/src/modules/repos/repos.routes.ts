import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { createRepoServerUploadJob, createRepoUploadJob, getRepoGameUploadJobs, getRepoUploadJobs } from '@/modules/repos/upload-jobs.controller';
import { createRepoGameImportJob, createRepoServerImportJob, getRepoImportJobs } from '@/modules/repos/import-jobs.controller';
import { checkGameCompatibility, checkServerCompatibility, compatibilityQuerySchema } from '@/modules/repos/repos.compatibility';
import { listGameRevisions, listServerRevisions, getGameRevisionManifest, getServerRevisionManifest, promoteGameRevision, promoteServerRevision } from './repo-revisions.controller';
import { gameRevisionListParamsSchema, serverRevisionListParamsSchema, gameRevisionParamsSchema, serverRevisionParamsSchema, revisionListQuerySchema, emptyRevisionQuerySchema, promoteRevisionSchema } from './repo-revisions.validation';
import {
  createRepoSchema,
  updateRepoSchema,
  listReposSchema,
  repoIdParamsSchema,
  repoGameParamsSchema,
  repoImageParamsSchema,
  listRemoteGamesSchema,
  listAllRemoteGamesSchema,
  uploadRepoGameSchema,
  startRepoImportSchema,
} from './repos.validation';
import {
  repoServerParamsSchema,
  uploadRepoServerSchema,
  listRemoteServersSchema,
} from './repos.servers.validation';
import {
  listRepos,
  getRepo,
  createRepo,
  updateRepo,
  deleteRepo,
  checkRepo,
  listRemoteGames,
  listAllRemoteGames,
  getRemoteGame,
  proxyRemoteImage,
  importRepoGame,
  uploadRepoGame,
  removeRepoGame,
} from './repos.controller';
import {
  listRemoteServers,
  getRemoteServer,
  uploadRepoServer,
  removeRepoServer,
  importRepoServer,
} from './repos.servers.controller';

export const reposRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

reposRouter.get('/', authenticate, adminOnly, validate(listReposSchema, 'query'), listRepos);
reposRouter.post('/', authenticate, adminOnly, validate(createRepoSchema), createRepo);

// Must be registered before '/:id' so "games" is not parsed as a repo id.
reposRouter.get(
  '/games',
  authenticate,
  adminOnly,
  validate(listAllRemoteGamesSchema, 'query'),
  listAllRemoteGames,
);

reposRouter.get('/import-jobs', authenticate, adminOnly, getRepoImportJobs);
reposRouter.get('/:id', authenticate, adminOnly, validate(repoIdParamsSchema, 'params'), getRepo);
reposRouter.get('/:id/upload-jobs', authenticate, adminOnly, validate(repoIdParamsSchema, 'params'), getRepoUploadJobs);
reposRouter.patch(
  '/:id',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  validate(updateRepoSchema),
  updateRepo,
);
reposRouter.delete(
  '/:id',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  deleteRepo,
);

reposRouter.get(
  '/:id/health',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  checkRepo,
);

reposRouter.get(
  '/:id/games',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  validate(listRemoteGamesSchema, 'query'),
  listRemoteGames,
);
// Registered before '/:id/games/:gameId' so "upload" is not parsed as a game id.
reposRouter.post(
  '/:id/games/upload',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  validate(uploadRepoGameSchema),
  uploadRepoGame,
);
reposRouter.post(
  '/:id/games/upload-jobs',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  validate(uploadRepoGameSchema),
  createRepoUploadJob,
);
reposRouter.get(
  '/:id/games/upload-jobs',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  getRepoGameUploadJobs,
);
reposRouter.delete(
  '/:id/games/:gameId',
  authenticate,
  adminOnly,
  validate(repoGameParamsSchema, 'params'),
  removeRepoGame,
);
reposRouter.get(
  '/:id/games/:gameId',
  authenticate,
  adminOnly,
  validate(repoGameParamsSchema, 'params'),
  getRemoteGame,
);
reposRouter.get('/:id/games/:gameId/compatibility', authenticate, adminOnly, validate(repoGameParamsSchema, 'params'), validate(compatibilityQuerySchema, 'query'), checkGameCompatibility);
reposRouter.get('/:id/games/:gameId/versions', authenticate, adminOnly, validate(gameRevisionListParamsSchema, 'params'), validate(revisionListQuerySchema, 'query'), listGameRevisions);
reposRouter.get('/:id/games/:gameId/versions/:generation/:revision/manifest', authenticate, adminOnly, validate(gameRevisionParamsSchema, 'params'), validate(emptyRevisionQuerySchema, 'query'), getGameRevisionManifest);
reposRouter.post('/:id/games/:gameId/versions/:generation/:revision/promote', authenticate, adminOnly, validate(gameRevisionParamsSchema, 'params'), validate(emptyRevisionQuerySchema, 'query'), validate(promoteRevisionSchema), promoteGameRevision);
reposRouter.get(
  '/:id/games/:gameId/images/:file',
  authenticate,
  adminOnly,
  validate(repoImageParamsSchema, 'params'),
  proxyRemoteImage,
);
reposRouter.post(
  '/:id/games/:gameId/import',
  authenticate,
  adminOnly,
  validate(repoGameParamsSchema, 'params'),
  importRepoGame,
);
reposRouter.post(
  '/:id/games/:gameId/import-jobs',
  authenticate,
  adminOnly,
  validate(repoGameParamsSchema, 'params'),
  validate(startRepoImportSchema),
  createRepoGameImportJob,
);

reposRouter.get(
  '/:id/servers',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  validate(listRemoteServersSchema, 'query'),
  listRemoteServers,
);
// Registered before '/:id/servers/:serverId' so "upload" is not parsed as a
// server id.
reposRouter.post(
  '/:id/servers/upload',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  validate(uploadRepoServerSchema),
  uploadRepoServer,
);
reposRouter.post(
  '/:id/servers/upload-jobs',
  authenticate,
  adminOnly,
  validate(repoIdParamsSchema, 'params'),
  validate(uploadRepoServerSchema),
  createRepoServerUploadJob,
);
reposRouter.delete(
  '/:id/servers/:serverId',
  authenticate,
  adminOnly,
  validate(repoServerParamsSchema, 'params'),
  removeRepoServer,
);
reposRouter.get(
  '/:id/servers/:serverId',
  authenticate,
  adminOnly,
  validate(repoServerParamsSchema, 'params'),
  getRemoteServer,
);
reposRouter.get('/:id/servers/:serverId/compatibility', authenticate, adminOnly, validate(repoServerParamsSchema, 'params'), validate(compatibilityQuerySchema, 'query'), checkServerCompatibility);
reposRouter.get('/:id/servers/:serverId/versions', authenticate, adminOnly, validate(serverRevisionListParamsSchema, 'params'), validate(revisionListQuerySchema, 'query'), listServerRevisions);
reposRouter.get('/:id/servers/:serverId/versions/:generation/:revision/manifest', authenticate, adminOnly, validate(serverRevisionParamsSchema, 'params'), validate(emptyRevisionQuerySchema, 'query'), getServerRevisionManifest);
reposRouter.post('/:id/servers/:serverId/versions/:generation/:revision/promote', authenticate, adminOnly, validate(serverRevisionParamsSchema, 'params'), validate(emptyRevisionQuerySchema, 'query'), validate(promoteRevisionSchema), promoteServerRevision);
reposRouter.post(
  '/:id/servers/:serverId/import',
  authenticate,
  adminOnly,
  validate(repoServerParamsSchema, 'params'),
  importRepoServer,
);
reposRouter.post(
  '/:id/servers/:serverId/import-jobs',
  authenticate,
  adminOnly,
  validate(repoServerParamsSchema, 'params'),
  validate(startRepoImportSchema),
  createRepoServerImportJob,
);
