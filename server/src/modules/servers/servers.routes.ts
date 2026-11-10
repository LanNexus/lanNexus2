import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { agentAuth } from '../../middleware/agent-auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import {
  uploadServerArchive as uploadServerArchiveMiddleware,
  uploadServerConfig as uploadServerConfigMiddleware,
  uploadServerImport,
  handleMulterError,
} from '../../middleware/upload';
import {
  exportServerController,
  importServerController,
} from './servers.export.controller';
import {
  createServerSchema,
  updateServerSchema,
  listServersSchema,
  serverStatusQuerySchema,
  uploadConfigSchema,
  installStatusSchema,
  runStatusSchema,
  heartbeatSchema,
} from './servers.validation';
import {
  listServers,
  getServer,
  createServer,
  updateServer,
  deleteServer,
  uploadServerArchive,
  removeServerArchive,
  listServerConfigs,
  uploadServerConfig,
  deleteServerConfig,
  getServerLiveStatus,
} from './servers.controller';
import {
  installServer,
  uninstallServer,
  startServer,
  stopServer,
  updateInstallStatus,
  updateRunStatus,
  heartbeat,
} from './servers.lifecycle';

export const serversRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

// Reads
serversRouter.get('/', validate(listServersSchema, 'query'), listServers);
serversRouter.get('/:id', getServer);
serversRouter.get('/:id/status', authenticate, adminOnly, validate(serverStatusQuerySchema, 'query'), getServerLiveStatus);
serversRouter.get('/:id/configs', listServerConfigs);

// Writes (admin only)
serversRouter.post('/', authenticate, adminOnly, validate(createServerSchema), createServer);
serversRouter.patch('/:id', authenticate, adminOnly, validate(updateServerSchema), updateServer);
serversRouter.delete('/:id', authenticate, adminOnly, deleteServer);

serversRouter.post(
  '/:id/archive',
  authenticate,
  adminOnly,
  uploadServerArchiveMiddleware.single('archive'),
  handleMulterError,
  uploadServerArchive,
);
serversRouter.delete('/:id/archive', authenticate, adminOnly, removeServerArchive);

serversRouter.post(
  '/:id/configs',
  authenticate,
  adminOnly,
  uploadServerConfigMiddleware.single('file'),
  handleMulterError,
  validate(uploadConfigSchema),
  uploadServerConfig,
);
serversRouter.delete('/:id/configs/:configId', authenticate, adminOnly, deleteServerConfig);

// Export / import
serversRouter.get('/:id/export', authenticate, adminOnly, exportServerController);
serversRouter.post(
  '/import',
  authenticate,
  adminOnly,
  uploadServerImport.single('file'),
  handleMulterError,
  importServerController,
);

// Lifecycle triggers (admin initiates, agent executes)
serversRouter.post('/:id/install', authenticate, adminOnly, installServer);
serversRouter.post('/:id/uninstall', authenticate, adminOnly, uninstallServer);
serversRouter.post('/:id/start', authenticate, adminOnly, startServer);
serversRouter.post('/:id/stop', authenticate, adminOnly, stopServer);

// Agent-facing status reporting (bearer token auth; agents have no session)
serversRouter.patch('/:id/install-status', agentAuth, validate(installStatusSchema), updateInstallStatus);
serversRouter.patch('/:id/run-status', agentAuth, validate(runStatusSchema), updateRunStatus);
serversRouter.post('/:id/heartbeat', agentAuth, validate(heartbeatSchema), heartbeat);
