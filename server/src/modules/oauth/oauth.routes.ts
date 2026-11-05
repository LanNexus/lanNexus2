import { createAsyncRouter } from '../../shared/utils/async-handler';
import { authenticate } from '../../middleware/auth';
import { discordLogin, discordCallback, discordUnlink, discordStatus } from './oauth.controller';

export const oauthRouter = createAsyncRouter();

// Public routes (browser redirect flow)
oauthRouter.get('/auth/discord', discordLogin);
oauthRouter.get('/auth/discord/callback', discordCallback);

// Authenticated routes
oauthRouter.get('/auth/discord/status', authenticate, discordStatus);
oauthRouter.delete('/auth/discord', authenticate, discordUnlink);
