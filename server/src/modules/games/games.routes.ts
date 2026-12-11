import type { Request, Response, RequestHandler } from 'express';
import { createAsyncRouter } from '../../shared/utils/async-handler';
import { ingestUpload } from '@/middleware/ingestion';
import { ARCHIVE_UPLOAD_DIR, SERVER_IMPORT_UPLOAD_DIR, uploadGameImport } from '@/middleware/upload';
import { importGameController } from './games.import';
import { env } from '@/config';
import { validate } from '../../middleware/validate';
import { authenticate, optionalAuthenticate } from '@/middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { uploadImage, uploadArchive, handleMulterError } from '../../middleware/upload';
import {
  createGameSchema,
  updateGameSchema,
  listGamesSchema,
  searchImportSchema,
  getAssetsSchema,
  importGameSchema,
  finderDetailsSchema,
  rawgDetailsSchema,
  downloadArtworkSchema,
} from './games.validation';
import { getProviderStatus } from './finder/finder.service';
import { downloadFinderArtwork } from '@/modules/games/finder/artwork.service';
import type { DownloadArtworkInput } from '@/modules/games/games.validation';
import { gameStatusQuerySchema } from '../query/query.validation';
import { getOrStart } from '../servers/servers.lifecycle';
import { listGameLibraryFiles, attachGameLibraryFile, detachGameLibraryFile } from '@/modules/library-files/library-file-links.controller';
import { gameLibraryFilesParamsSchema, gameLibraryFileLinkParamsSchema } from '@/modules/library-files/library-file-links.validation';
import { getGameServerConnection, listGameServersController, matchmakingRateLimit, noMatchmakingCache } from '@/modules/servers/servers.matchmaking.controller';
import { matchmakingConnectionParamsSchema, matchmakingConnectionQuerySchema, matchmakingGameParamsSchema, matchmakingListQuerySchema } from '@/modules/servers/servers.matchmaking.validation';
import { gameRepositoryUpgradeSchema, getGameRepositoryUpgrade, repositoryUpgradeNoStore, upgradeGameRepository } from '@/modules/repos/repository-upgrade';
import {
  uploadImages,
  uploadGameArchive,
  listGames,
  getGame,
  takeOverGame,
  getGameStatus,
  exportGameController,
  createGame,
  updateGame,
  deleteGame,
  searchFinderGames,
  searchSteamGridDb,
  searchSteamStore,
  getFinderDetails,
  getFinderDetailsByProvider,
  getFinderIcon,
  getFinderAssets,
  importGameFromFinder,
} from './games.controller';

export const gamesRouter = createAsyncRouter();

gamesRouter.post('/import', authenticate, authorize(role(ROLES.ADMIN)),
  ingestUpload({ directory: SERVER_IMPORT_UPLOAD_DIR, maxBytes: env.REPO_IMPORT_MAX_BYTES }, uploadGameImport.single('file'), importGameController), handleMulterError);

// List & get (public)
gamesRouter.get('/', optionalAuthenticate, validate(listGamesSchema, 'query'), listGames);

// Game finder config check (public) — must be registered before /:id routes
gamesRouter.get('/finder/status', (req, res) => {
  res.json(getProviderStatus());
});

gamesRouter.get('/:id', optionalAuthenticate, getGame);

gamesRouter.get('/:id/servers', noMatchmakingCache, authenticate,
  validate(matchmakingGameParamsSchema, 'params'), validate(matchmakingListQuerySchema, 'query'), listGameServersController);
gamesRouter.get('/:id/servers/:serverId/connection', noMatchmakingCache, authenticate, matchmakingRateLimit,
  validate(matchmakingConnectionParamsSchema, 'params'), validate(matchmakingConnectionQuerySchema, 'query'), getGameServerConnection);

// Game server status query (authenticated — host required, port optional)
gamesRouter.get('/:id/status', authenticate, validate(gameStatusQuerySchema, 'query'), getGameStatus);

// Get a running server for this game, starting/installing one if needed.
// Called by the game client's `get_or_start_server` block runtime.
gamesRouter.post('/:id/get-or-start', authenticate, getOrStart);

// Write operations (admin only)
const adminOnly = authorize(role(ROLES.ADMIN));
gamesRouter.get('/:id/repository-upgrade', repositoryUpgradeNoStore, authenticate, adminOnly, getGameRepositoryUpgrade);
gamesRouter.post('/:id/repository-upgrade', repositoryUpgradeNoStore, authenticate, adminOnly, validate(gameRepositoryUpgradeSchema), upgradeGameRepository);
gamesRouter.post('/:id/take-over', authenticate, adminOnly, takeOverGame);

const libraryFilesNoStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
gamesRouter.get('/:id/library-files', libraryFilesNoStore, optionalAuthenticate, validate(gameLibraryFilesParamsSchema, 'params'), listGameLibraryFiles);
gamesRouter.put('/:id/library-files/:fileId', libraryFilesNoStore, authenticate, adminOnly, validate(gameLibraryFileLinkParamsSchema, 'params'), attachGameLibraryFile);
gamesRouter.delete('/:id/library-files/:fileId', libraryFilesNoStore, authenticate, adminOnly, validate(gameLibraryFileLinkParamsSchema, 'params'), detachGameLibraryFile);

// Export game as ZIP (admin only)
gamesRouter.get('/:id/export', authenticate, adminOnly, exportGameController);

gamesRouter.post(
  '/upload',
  authenticate,
  adminOnly,
  uploadImage.fields([
    { name: 'icon', maxCount: 1 },
    { name: 'logo', maxCount: 1 },
    { name: 'headerImage', maxCount: 1 },
    { name: 'imageCard', maxCount: 1 },
    { name: 'heroImage', maxCount: 1 },
  ]),
  handleMulterError,
  uploadImages,
);

gamesRouter.post(
  '/upload-archive',
  authenticate,
  adminOnly,
  ingestUpload({ directory: ARCHIVE_UPLOAD_DIR, maxBytes: env.ARCHIVE_UPLOAD_MAX_BYTES }, uploadArchive.single('archive'), uploadGameArchive),
  handleMulterError,
);

gamesRouter.post('/', authenticate, adminOnly, validate(createGameSchema), createGame);
gamesRouter.patch('/:id', authenticate, adminOnly, validate(updateGameSchema), updateGame);
gamesRouter.delete('/:id', authenticate, adminOnly, deleteGame);

// Game finder search & import (specific routes before parameterized)
gamesRouter.get(
  '/finder/search',
  authenticate,
  adminOnly,
  validate(searchImportSchema, 'query'),
  searchFinderGames,
);
gamesRouter.get(
  '/finder/details/:provider/:externalId',
  authenticate,
  adminOnly,
  validate(finderDetailsSchema, 'params'),
  getFinderDetailsByProvider,
);
gamesRouter.get(
  '/finder/details/:externalId',
  authenticate,
  adminOnly,
  validate(rawgDetailsSchema, 'params'),
  getFinderDetails,
);
gamesRouter.get(
  '/finder/steamgrid/search',
  authenticate,
  adminOnly,
  validate(searchImportSchema, 'query'),
  searchSteamGridDb,
);
gamesRouter.get(
  '/finder/steam/search',
  authenticate,
  adminOnly,
  validate(searchImportSchema, 'query'),
  searchSteamStore,
);
gamesRouter.get(
  '/finder/assets',
  authenticate,
  adminOnly,
  validate(getAssetsSchema, 'query'),
  getFinderAssets,
);
gamesRouter.post(
  '/finder/artwork',
  authenticate,
  adminOnly,
  validate(downloadArtworkSchema),
  async (req: Request) => downloadFinderArtwork(req.body as DownloadArtworkInput),
);
gamesRouter.post(
  '/finder/import',
  authenticate,
  adminOnly,
  validate(importGameSchema),
  importGameFromFinder,
);
gamesRouter.get(
  '/finder/:gameId/icon',
  authenticate,
  adminOnly,
  getFinderIcon,
);
