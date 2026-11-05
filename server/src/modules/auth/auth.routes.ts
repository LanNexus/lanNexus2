import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { registerSchema, loginSchema, updateProfileSchema, updatePasswordSchema } from './auth.validation';
import { register, login, logout, me, updateProfile, updatePassword } from './auth.controller';

export const authRouter = createAsyncRouter();

authRouter.post('/auth/register', validate(registerSchema), register);
authRouter.post('/auth/login', validate(loginSchema), login);
authRouter.post('/auth/logout', authenticate, logout);
authRouter.get('/auth/me', authenticate, me);
authRouter.put('/auth/profile', authenticate, validate(updateProfileSchema), updateProfile);
authRouter.put('/auth/password', authenticate, validate(updatePasswordSchema), updatePassword);
