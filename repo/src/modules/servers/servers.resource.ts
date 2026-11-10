import type { ServerRow } from '@/db/schema';
import type { ServerManifest } from '@/ingest/server-manifest';

export interface ServerSummary {
  id: string;
  name: string;
  gameId: string | null;
  gameName: string | null;
  gamedigType: string | null;
  status: string | null;
  downloadUrl: string;
  size: number;
  sha256: string;
  updatedAt: string;
}

/** Absolute URL of the server's export zip download endpoint. */
export function serverDownloadUrl(id: string, publicUrl: string): string {
  return `${publicUrl}/servers/${id}/download`;
}

export function toSummary(
  row: ServerRow,
  manifest: ServerManifest,
  publicUrl: string,
): ServerSummary {
  return {
    id: row.id,
    name: row.name,
    gameId: row.game_id,
    gameName: row.game_name,
    gamedigType: manifest.gamedigType ?? null,
    status: manifest.status ?? null,
    downloadUrl: serverDownloadUrl(row.id, publicUrl),
    size: row.size,
    sha256: row.sha256,
    updatedAt: row.updated_at,
  };
}

/**
 * Full detail: the manifest exactly as exported (extra fields preserved), with
 * size/sha256 and a download URL added. Server manifests carry no image fields,
 * so nothing is rewritten.
 */
export function toDetail(
  row: ServerRow,
  manifest: ServerManifest,
  publicUrl: string,
): Record<string, unknown> {
  return {
    ...manifest,
    downloadUrl: serverDownloadUrl(row.id, publicUrl),
    size: row.size,
    sha256: row.sha256,
  };
}
