import type { Request, Response } from 'express';
import { createAsyncRouter } from '../../shared/utils/async-handler';
import { ingestUpload } from '@/middleware/ingestion';
import { ARCHIVE_UPLOAD_DIR } from '@/middleware/upload';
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
import {
  uploadImages,
  uploadGameArchive,
  listGames,
  getGame,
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

// List & get (public)
gamesRouter.get('/', optionalAuthenticate, validate(listGamesSchema, 'query'), listGames);

// Game finder config check (public) — must be registered before /:id routes
gamesRouter.get('/finder/status', (req, res) => {
  res.json(getProviderStatus());
});

gamesRouter.get('/:id', optionalAuthenticate, getGame);

// Game server status query (authenticated — host required, port optional)
gamesRouter.get('/:id/status', authenticate, validate(gameStatusQuerySchema, 'query'), getGameStatus);

// Get a running server for this game, starting/installing one if needed.
// Called by the game client's `get_or_start_server` block runtime.
gamesRouter.post('/:id/get-or-start', authenticate, getOrStart);

// Write operations (admin only)
const adminOnly = authorize(role(ROLES.ADMIN));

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
