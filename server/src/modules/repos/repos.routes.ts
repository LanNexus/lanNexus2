import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import {
  createRepoSchema,
  updateRepoSchema,
  listReposSchema,
  repoIdParamsSchema,
  repoGameParamsSchema,
  repoImageParamsSchema,
  listRemoteGamesSchema,
} from './repos.validation';
import {
  listRepos,
  getRepo,
  createRepo,
  updateRepo,
  deleteRepo,
  checkRepo,
  listRemoteGames,
  getRemoteGame,
  proxyRemoteImage,
  importRepoGame,
} from './repos.controller';

export const reposRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

reposRouter.get('/', authenticate, adminOnly, validate(listReposSchema, 'query'), listRepos);
reposRouter.post('/', authenticate, adminOnly, validate(createRepoSchema), createRepo);

reposRouter.get('/:id', authenticate, adminOnly, validate(repoIdParamsSchema, 'params'), getRepo);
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
reposRouter.get(
  '/:id/games/:gameId',
  authenticate,
  adminOnly,
  validate(repoGameParamsSchema, 'params'),
  getRemoteGame,
);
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
