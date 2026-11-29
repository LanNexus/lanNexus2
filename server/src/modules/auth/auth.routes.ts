import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { registerSchema, loginSchema, updateProfileSchema, updatePasswordSchema } from './auth.validation';
import { register, login, logout, me, updateProfile, updatePassword } from './auth.controller';
import { z } from 'zod';
import { credentialsSchema, identitySecret, profileSchema } from '@lannexus/cloud-identity';
import {
  approveCloudSessionShare, cloudLogin, finishCloudLogin, getCloudProfile, linkCloudProfile, requireJson, startCloudLogin,
  startCloudSessionShare, updateCloudProfile,
} from '@/modules/cloud/cloud-identity.controller';
import { desktopRateLimit } from './desktop.controller';

export const authRouter = createAsyncRouter();

authRouter.post('/auth/register', validate(registerSchema), register);
authRouter.post('/auth/login', validate(loginSchema), login);
authRouter.post('/auth/logout', authenticate, logout);
authRouter.get('/auth/me', authenticate, me);
authRouter.put('/auth/profile', authenticate, validate(updateProfileSchema), updateProfile);
authRouter.put('/auth/password', authenticate, validate(updatePasswordSchema), updatePassword);
authRouter.post('/auth/cloud/login', requireJson, desktopRateLimit, validate(credentialsSchema.strict()), cloudLogin);
authRouter.get('/auth/cloud/start', desktopRateLimit, startCloudLogin);
authRouter.get('/auth/cloud/callback', desktopRateLimit, finishCloudLogin);
authRouter.get('/auth/cloud/share', desktopRateLimit, startCloudSessionShare);
authRouter.get('/auth/cloud/share/approve', desktopRateLimit, approveCloudSessionShare);
authRouter.get('/auth/cloud/profile', authenticate, getCloudProfile);
authRouter.put('/auth/cloud/profile', requireJson, authenticate, validate(profileSchema), updateCloudProfile);
authRouter.post('/auth/cloud/link', requireJson, authenticate, desktopRateLimit, validate(z.object({ code: identitySecret }).strict()), linkCloudProfile);
