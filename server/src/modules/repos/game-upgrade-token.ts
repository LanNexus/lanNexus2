import { createHash } from 'node:crypto';
import type { Game } from '@/db/schema';

export function gameUpgradeToken(game: Game, libraryFileIds: number[]): string {
  return createHash('sha256').update(JSON.stringify([game, [...libraryFileIds].sort((a, b) => a - b)])).digest('hex');
}