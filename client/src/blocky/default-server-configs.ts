/**
 * Static default server config list.
 *
 * The editor can override this via the serverConfigs prop. It is intentionally
 * empty: config files are deployment-specific and are normally supplied by the
 * host application at runtime.
 */
import type { ServerConfig } from './types';

export const DEFAULT_SERVER_CONFIGS: ServerConfig[] = [];
