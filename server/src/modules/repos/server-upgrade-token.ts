import { createHash } from 'node:crypto';
import type { Server, ServerConfig } from '@/db/schema';

export type ServerUpgradeConfigSnapshot = {
  config: ServerConfig;
  contentRevision: string;
};

export function serverUpgradeToken(
  server: Server,
  configs: ServerUpgradeConfigSnapshot[],
  libraryFileIds: number[],
): string {
  const sortedConfigs = [...configs].sort((left, right) => left.config.id - right.config.id);
  const sortedLibraryFileIds = [...libraryFileIds].sort((left, right) => left - right);
  return createHash('sha256').update(JSON.stringify([server, sortedConfigs, sortedLibraryFileIds])).digest('hex');
}