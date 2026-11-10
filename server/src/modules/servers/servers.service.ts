import fs from 'node:fs';
import crypto from 'node:crypto';
import { env } from '../../config';
import { archiveUrlToPath, serverArchiveUrlToPath } from '../../middleware/upload';
import type { Agent, Game, Server } from '../../db/schema';

export interface ResolvedServerScripts {
  install: string | null;
  uninstall: string | null;
  play: string | null;
  stop: string | null;
  query: string | null;
  installBlockly: Record<string, unknown> | null;
  uninstallBlockly: Record<string, unknown> | null;
  playBlockly: Record<string, unknown> | null;
  stopBlockly: Record<string, unknown> | null;
  queryBlockly: Record<string, unknown> | null;
}

/**
 * Resolve the scripts for a server: a per-server override wins, otherwise the
 * linked game's script is used. This mirrors the AgentGame accessors in the
 * Laravel reference (instance script -> game default -> null).
 */
export function resolveScripts(server: Server, game: Game | undefined): ResolvedServerScripts {
  return {
    install: server.install ?? game?.install ?? null,
    uninstall: server.uninstall ?? game?.uninstall ?? null,
    play: server.play ?? game?.play ?? null,
    stop: server.stop ?? game?.stop ?? null,
    query: server.query ?? game?.query ?? null,
    installBlockly: server.installBlockly ?? game?.installBlockly ?? null,
    uninstallBlockly: server.uninstallBlockly ?? game?.uninstallBlockly ?? null,
    playBlockly: server.playBlockly ?? game?.playBlockly ?? null,
    stopBlockly: server.stopBlockly ?? game?.stopBlockly ?? null,
    queryBlockly: server.queryBlockly ?? game?.queryBlockly ?? null,
  };
}

/** GameDig protocol type: server override -> game gamedigType. */
export function resolveGamedigType(server: Server, game: Game | undefined): string | null {
  return server.gamedigType ?? game?.gamedigType ?? null;
}

/** Query port: server override -> game default. */
export function resolveQueryPort(server: Server, game: Game | undefined): number | null {
  return server.queryPort ?? game?.queryPort ?? null;
}

/** Executable: server override -> game default. */
export function resolveExecutable(server: Server, game: Game | undefined): string | null {
  return server.executable ?? game?.executable ?? null;
}

/** Base URL for an agent's HTTP API, falling back to AGENT_API_PORT. */
export function agentBaseUrl(agent: { ip: string; apiPort: number | null }): string {
  const port = agent.apiPort ?? env.AGENT_API_PORT;
  // IPv6 literals must be bracketed in a URL host.
  const host = agent.ip.includes(':') && !agent.ip.startsWith('[') ? `[${agent.ip}]` : agent.ip;
  return `http://${host}:${port}`;
}

/** Absolute URL an agent can use to download a stored archive. */
export function archiveUrlForAgent(archive: string): string {
  return `${env.AGENT_ACCESS_URL.replace(/\/+$/, '')}${archive}`;
}

/** SHA-256 of a locally stored archive, or null when it cannot be read. */
export async function checksumForArchiveUrl(url: string): Promise<string | null> {
  const filePath = serverArchiveUrlToPath(url) ?? archiveUrlToPath(url);
  if (!filePath || !fs.existsSync(filePath)) return null;

  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
