import { createAsyncRouter } from '@/shared/utils/async-handler';
import { authenticate } from '@/middleware/auth';
import { validate } from '@/middleware/validate';
import { z } from 'zod';
import { basicLoginSchema, desktopStartSchema, desktopPollSchema, desktopApprovalSchema, desktopForgetSchema } from '@/modules/auth/desktop.validation';
import { desktopApprove, desktopBasic, desktopCancel, desktopConfig, desktopForget, desktopPoll, desktopRateLimit, desktopStart, desktopVerify, noDesktopCache } from '@/modules/auth/desktop.controller';

export const desktopAuthRouter = createAsyncRouter();
desktopAuthRouter.use('/auth', noDesktopCache);
desktopAuthRouter.get('/auth/config', desktopConfig);
desktopAuthRouter.post('/auth/desktop/basic', desktopRateLimit, validate(basicLoginSchema), desktopBasic);
desktopAuthRouter.post('/auth/desktop/start', desktopRateLimit, validate(desktopStartSchema), desktopStart);
desktopAuthRouter.post('/auth/desktop/poll', validate(desktopPollSchema), desktopPoll);
desktopAuthRouter.post('/auth/desktop/cancel', validate(desktopPollSchema), desktopCancel);
desktopAuthRouter.get('/auth/desktop/verify/:id', desktopRateLimit, validate(z.object({ id: z.string().uuid() }), 'params'), desktopVerify);
desktopAuthRouter.post('/auth/desktop/approve', desktopRateLimit, validate(desktopApprovalSchema), desktopApprove);
desktopAuthRouter.post('/auth/desktop/forget', authenticate, validate(desktopForgetSchema), desktopForget);
