import { createAsyncRouter } from '@/shared/utils/async-handler';
import { authenticate } from '@/middleware/auth';
import { validate } from '@/middleware/validate';
import { z } from 'zod';
import { basicLoginSchema, desktopStartSchema, desktopPollSchema, desktopForgetSchema } from '@/modules/auth/desktop.validation';
import { desktopBasic, desktopBrowserApproval, desktopBrowserStart, desktopCancel, desktopConfig, desktopForget, desktopPoll, desktopRateLimit, desktopStart, desktopVerify, noDesktopCache } from '@/modules/auth/desktop.controller';

export const desktopAuthRouter = createAsyncRouter();
desktopAuthRouter.use('/auth', noDesktopCache);
desktopAuthRouter.get('/auth/config', desktopConfig);
desktopAuthRouter.post('/auth/desktop/basic', desktopRateLimit, validate(basicLoginSchema), desktopBasic);
desktopAuthRouter.post('/auth/desktop/start', desktopRateLimit, validate(desktopStartSchema), desktopStart);
desktopAuthRouter.post('/auth/desktop/browser', desktopRateLimit, validate(desktopStartSchema), desktopBrowserStart);
desktopAuthRouter.get('/auth/desktop/browser/:id', desktopRateLimit, desktopBrowserApproval);
desktopAuthRouter.post('/auth/desktop/browser/:id', desktopRateLimit, desktopBrowserApproval);
desktopAuthRouter.post('/auth/desktop/poll', validate(desktopPollSchema), desktopPoll);
desktopAuthRouter.post('/auth/desktop/cancel', validate(desktopPollSchema), desktopCancel);
desktopAuthRouter.get('/auth/desktop/verify/:id', desktopRateLimit, validate(z.object({ id: z.string().uuid() }), 'params'), desktopVerify);
desktopAuthRouter.post('/auth/desktop/forget', authenticate, validate(desktopForgetSchema), desktopForget);
