import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { uploadImage } from '../../middleware/upload';
import { createGameSchema, updateGameSchema, listGamesSchema } from './games.validation';
import {
  uploadImages,
  listGames,
  getGame,
  createGame,
  updateGame,
  deleteGame,
} from './games.controller';

export const gamesRouter = createAsyncRouter();

// List & get (public)
gamesRouter.get('/', validate(listGamesSchema, 'query'), listGames);
gamesRouter.get('/:id', getGame);

// Write operations (admin only)
const adminOnly = authorize(role(ROLES.ADMIN));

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
  uploadImages,
);

gamesRouter.post('/', authenticate, adminOnly, validate(createGameSchema), createGame);
gamesRouter.patch('/:id', authenticate, adminOnly, validate(updateGameSchema), updateGame);
gamesRouter.delete('/:id', authenticate, adminOnly, deleteGame);
