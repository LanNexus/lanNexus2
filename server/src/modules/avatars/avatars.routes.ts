import { createAsyncRouter } from '../../shared/utils/async-handler';
import { serveAvatar, getUsage } from './avatars.controller';

export const avatarsRouter = createAsyncRouter();

// Usage / health info
avatarsRouter.get('/', getUsage);

// Image endpoints — style is the avatar format name, extension is the output format
avatarsRouter.get('/:style.svg', serveAvatar);
avatarsRouter.get('/:style.png', serveAvatar);
avatarsRouter.get('/:style.jpg', serveAvatar);
