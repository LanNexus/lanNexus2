import type { ServerConfigField, UpdateServerPayload } from '../api/servers';
import { configFingerprint } from './server-config';

export const scriptOperations = ['install', 'uninstall', 'play', 'stop', 'query'] as const;
export type ScriptOperationKey = (typeof scriptOperations)[number];

/**
 * Normalized snapshot of the editable server form state. Both the loaded
 * baseline and the current draft use the same normalization (trimmed text,
 * null for blank nullable fields) so unchanged fields compare equal.
 */
export interface ServerFormSnapshot {
  name: string;
  description: string;
  gameId: string;
  agentId: number | null;
  /** Effective value: the App ID when the install source is SteamCMD, else null. */
  steamAppId: string | null;
  executable: string;
  gamedigType: string | null;
  queryPort: number | null;
  serverPort: number | null;
  maxPlayers: number | null;
  autoStart: boolean;
  configFields: ServerConfigField[];
  configFieldsFingerprint: string;
  scripts: Record<ScriptOperationKey, string>;
  blockly: Record<ScriptOperationKey, Record<string, unknown>>;
}

/**
 * Build a partial PATCH payload containing only fields that differ from the
 * loaded baseline, so saving never overwrites a concurrent editor's changes
 * to fields this form did not touch.
 *
 * Rules that mirror the API contract:
 * - Omitted keys are left unchanged by PATCH /servers/:id.
 * - description, agentId, steamAppId, gamedigType and scripts use null to clear.
 * - executable, queryPort, serverPort and maxPlayers cannot be cleared via
 *   PATCH (non-nullable); a blank draft value stays omitted.
 * - A changed script and its Blockly workspace are always sent together.
 * - Runtime state (status, pid, ...), serverConfig values, and archive fields
 *   are never part of the form payload.
 */
export function buildServerUpdatePayload(
  baseline: ServerFormSnapshot,
  current: ServerFormSnapshot,
): UpdateServerPayload {
  const payload: UpdateServerPayload = {};

  // A blank name is meaningful: the server re-derives "<Game> Server".
  if (current.name !== baseline.name) payload.name = current.name;
  if (current.description !== baseline.description) payload.description = current.description || null;
  if (current.gameId !== baseline.gameId) payload.gameId = current.gameId;
  // Only include agentId when it changed: it carries an assignment
  // compare-and-swap conflict check on the server.
  if (current.agentId !== baseline.agentId) payload.agentId = current.agentId;
  if (current.steamAppId !== baseline.steamAppId) payload.steamAppId = current.steamAppId;
  if (current.executable !== baseline.executable && current.executable) payload.executable = current.executable;
  if (current.gamedigType !== baseline.gamedigType) payload.gamedigType = current.gamedigType;
  if (current.queryPort !== baseline.queryPort && current.queryPort !== null) payload.queryPort = current.queryPort;
  if (current.serverPort !== baseline.serverPort && current.serverPort !== null) payload.serverPort = current.serverPort;
  if (current.maxPlayers !== baseline.maxPlayers && current.maxPlayers !== null) payload.maxPlayers = current.maxPlayers;
  if (current.autoStart !== baseline.autoStart) payload.autoStart = current.autoStart;
  if (current.configFieldsFingerprint !== baseline.configFieldsFingerprint) {
    payload.serverConfigFields = current.configFields;
  }

  for (const operation of scriptOperations) {
    const scriptChanged = current.scripts[operation] !== baseline.scripts[operation];
    // Canonical comparison ignores key reordering from Blockly round-trips.
    const workspaceChanged = configFingerprint(current.blockly[operation] ?? {})
      !== configFingerprint(baseline.blockly[operation] ?? {});
    if (scriptChanged || workspaceChanged) {
      // Null (not undefined) persists a cleared script; {} clears a workspace.
      payload[operation] = current.scripts[operation] || null;
      const blocklyKey = `${operation}Blockly` as `${ScriptOperationKey}Blockly`;
      payload[blocklyKey] = current.blockly[operation] ?? {};
    }
  }

  return payload;
}

export function hasServerUpdateChanges(payload: UpdateServerPayload): boolean {
  return Object.keys(payload).length > 0;
}