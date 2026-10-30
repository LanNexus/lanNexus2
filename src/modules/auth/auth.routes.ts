import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { registerSchema, loginSchema } from './auth.validation';
import { register, login, logout, me } from './auth.controller';

export const authRouter = createAsyncRouter();

authRouter.post('/auth/register', validate(registerSchema), register);
authRouter.post('/auth/login', validate(loginSchema), login);
authRouter.post('/auth/logout', authenticate, logout);
authRouter.get('/auth/me', authenticate, me);
