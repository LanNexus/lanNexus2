import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { listUsersSchema, createUserSchema, updateUserSchema } from './admin.validation';
import { listUsers, getUser, createUser, updateUser, deleteUser } from './admin.controller';
import { brandingSchema, getBranding, saveBranding, saveBrandingLogo, removeBrandingLogo, uploadBrandingLogo } from '@/modules/admin/branding';
import { handleMulterError } from '@/middleware/upload';
import { getIntegrations, saveIntegrations } from '@/modules/integrations/integrations.controller';
import { updateIntegrationsSchema } from '@/modules/integrations/integrations.validation';
import { getCloudSettings, saveCloudSettings, pushCloudCatalog } from '@/modules/cloud/cloud.controller';
import { saveCloudSettingsSchema } from '@/modules/cloud/cloud.validation';

export const adminRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

adminRouter.get('/cloud', authenticate, adminOnly, getCloudSettings);
adminRouter.put('/cloud', authenticate, adminOnly, validate(saveCloudSettingsSchema), saveCloudSettings);
adminRouter.post('/cloud/push', authenticate, adminOnly, pushCloudCatalog);
adminRouter.get('/integrations', authenticate, adminOnly, getIntegrations);
adminRouter.patch('/integrations', authenticate, adminOnly, validate(updateIntegrationsSchema), saveIntegrations);
adminRouter.get('/branding', authenticate, adminOnly, async () => getBranding());
adminRouter.patch('/branding', authenticate, adminOnly, validate(brandingSchema), saveBranding);
adminRouter.post('/branding/logo', authenticate, adminOnly, uploadBrandingLogo, handleMulterError, saveBrandingLogo);
adminRouter.delete('/branding/logo', authenticate, adminOnly, removeBrandingLogo);

adminRouter.get('/users', authenticate, adminOnly, validate(listUsersSchema, 'query'), listUsers);
adminRouter.get('/users/:id', authenticate, adminOnly, getUser);
adminRouter.post('/users', authenticate, adminOnly, validate(createUserSchema), createUser);
adminRouter.patch('/users/:id', authenticate, adminOnly, validate(updateUserSchema), updateUser);
adminRouter.delete('/users/:id', authenticate, adminOnly, deleteUser);
