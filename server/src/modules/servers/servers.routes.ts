import { createAsyncRouter } from '../../shared/utils/async-handler';
import { ingestUpload } from '@/middleware/ingestion';
import { SERVER_ARCHIVE_UPLOAD_DIR, SERVER_IMPORT_UPLOAD_DIR } from '@/middleware/upload';
import { env } from '@/config';
import { validate } from '../../middleware/validate';
import { authenticate, optionalAuthenticate } from '../../middleware/auth';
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
  updateServerConfigSchema,
  listServersSchema,
  serverStatusQuerySchema,
  uploadConfigSchema,
  installStatusSchema,
  runStatusSchema,
  heartbeatSchema,
  updateConfigContentSchema,
} from './servers.validation';
import {
  listServers,
  getServer,
  listServerLogs,
  createServer,
  cloneServer,
  convertServer,
  updateServer,
  updateServerConfig,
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
  restartServer,
  reinstallServer,
  updateInstallStatus,
  updateRunStatus,
  heartbeat,
} from './servers.lifecycle';
import { getServerConfigContent, updateServerConfigContent } from '@/modules/servers/servers.config-files';
import { listServerLibraryFiles, attachServerLibraryFile, detachServerLibraryFile } from '@/modules/library-files/library-file-links.controller';
import { optionalLibraryViewer } from '@/modules/library-files/library-files.access';
import { serverLibraryFilesParamsSchema, serverLibraryFileLinkParamsSchema } from '@/modules/library-files/library-file-links.validation';
import { deleteRconSettings, getRconSettings, getRconStatus, rconSettingsSchema, updateRconSettings } from '@/modules/servers/rcon/settings';
import { executeRconCommand, rconCommandSchema, rconRateLimit } from '@/modules/servers/rcon/commands';
import { getScriptReview, repairScriptReview, repairScriptSchema } from '@/modules/servers/servers.script-review';
import { getServerRepositoryUpgrade, repositoryUpgradeNoStore } from '@/modules/repos/repository-upgrade';

export const serversRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));
const moderatorOrAdmin = authorize(role(ROLES.MODERATOR));

serversRouter.get('/:id/repository-upgrade', repositoryUpgradeNoStore, authenticate, adminOnly, getServerRepositoryUpgrade);
serversRouter.get('/:id/rcon/settings', authenticate, adminOnly, getRconSettings);
serversRouter.patch('/:id/rcon/settings', authenticate, adminOnly, validate(rconSettingsSchema), updateRconSettings);
serversRouter.delete('/:id/rcon/settings', authenticate, adminOnly, deleteRconSettings);
serversRouter.get('/:id/rcon/status', authenticate, moderatorOrAdmin, getRconStatus);
serversRouter.post('/:id/rcon/commands', authenticate, moderatorOrAdmin, rconRateLimit, validate(rconCommandSchema), executeRconCommand);
serversRouter.get('/:id/script-review', authenticate, adminOnly, getScriptReview);
serversRouter.post('/:id/script-review', authenticate, adminOnly, validate(repairScriptSchema), repairScriptReview);

// Reads
serversRouter.get('/', optionalAuthenticate, validate(listServersSchema, 'query'), listServers);
serversRouter.get('/:id', optionalAuthenticate, getServer);
serversRouter.get('/:id/status', authenticate, adminOnly, validate(serverStatusQuerySchema, 'query'), getServerLiveStatus);
serversRouter.get('/:id/logs', authenticate, adminOnly, listServerLogs);
serversRouter.get('/:id/configs', listServerConfigs);
serversRouter.get('/:id/library-files', optionalLibraryViewer, validate(serverLibraryFilesParamsSchema, 'params'), listServerLibraryFiles);
serversRouter.put('/:id/library-files/:fileId', authenticate, adminOnly, validate(serverLibraryFileLinkParamsSchema, 'params'), attachServerLibraryFile);
serversRouter.delete('/:id/library-files/:fileId', authenticate, adminOnly, validate(serverLibraryFileLinkParamsSchema, 'params'), detachServerLibraryFile);
serversRouter.get('/:id/configs/:configId/content', authenticate, moderatorOrAdmin, getServerConfigContent);
serversRouter.put('/:id/configs/:configId/content', authenticate, moderatorOrAdmin, validate(updateConfigContentSchema), updateServerConfigContent);
serversRouter.patch('/:id/configuration', authenticate, moderatorOrAdmin, validate(updateServerConfigSchema), updateServerConfig);

// Writes (admin only)
serversRouter.post('/', authenticate, adminOnly, validate(createServerSchema), createServer);
serversRouter.post('/:id/clone', authenticate, adminOnly, cloneServer);
serversRouter.post('/:id/convert', authenticate, adminOnly, convertServer);
serversRouter.patch('/:id', authenticate, adminOnly, validate(updateServerSchema), updateServer);
serversRouter.delete('/:id', authenticate, adminOnly, deleteServer);

serversRouter.post(
  '/:id/archive',
  authenticate,
  adminOnly,
  ingestUpload({ directory: SERVER_ARCHIVE_UPLOAD_DIR, maxBytes: env.ARCHIVE_UPLOAD_MAX_BYTES }, uploadServerArchiveMiddleware.single('archive'), uploadServerArchive),
  handleMulterError,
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
  ingestUpload({ directory: SERVER_IMPORT_UPLOAD_DIR, maxBytes: env.SERVER_IMPORT_MAX_BYTES }, uploadServerImport.single('file'), importServerController),
  handleMulterError,
);

// Lifecycle triggers
serversRouter.post('/:id/install', authenticate, moderatorOrAdmin, installServer);
serversRouter.post('/:id/uninstall', authenticate, moderatorOrAdmin, uninstallServer);
serversRouter.post('/:id/start', authenticate, moderatorOrAdmin, startServer);
serversRouter.post('/:id/stop', authenticate, moderatorOrAdmin, stopServer);
serversRouter.post('/:id/restart', authenticate, moderatorOrAdmin, restartServer);
serversRouter.post('/:id/reinstall', authenticate, moderatorOrAdmin, reinstallServer);

// Agent-facing status reporting (bearer token auth; agents have no session)
serversRouter.patch('/:id/install-status', agentAuth, validate(installStatusSchema), updateInstallStatus);
serversRouter.patch('/:id/run-status', agentAuth, validate(runStatusSchema), updateRunStatus);
serversRouter.post('/:id/heartbeat', agentAuth, validate(heartbeatSchema), heartbeat);
