import type { GameRow } from '@/db/schema';
import type { Manifest } from '@/ingest/manifest';
import { IMAGE_FIELDS, imageUrl } from '@/shared/images';

export interface GameSummary {
  id: string;
  name: string;
  type: string;
  platform: 'steam' | 'archive';
  status: string;
  description: string | null;
  needsKey: boolean;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  executable: string | null;
  executables: string[];
  downloadUrl: string;
  size: number;
  sha256: string;
  updatedAt: string;
  steamAppId: string | null;
  rawgId: string | null;
  steamGridDbId: string | null;
}

/** Absolute URL of the game's zip archive download endpoint. */
export function downloadUrl(id: string, publicUrl: string): string {
  return `${publicUrl}/games/${id}/download`;
}

export function parseExecutables(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export function toSummary(row: GameRow, manifest: Manifest, publicUrl: string): GameSummary {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    platform: manifest.platform,
    status: row.status,
    description: row.description,
    needsKey: row.needs_key !== 0,
    icon: imageUrl(manifest.icon, row.id, publicUrl),
    logo: imageUrl(manifest.logo, row.id, publicUrl),
    headerImage: imageUrl(manifest.headerImage, row.id, publicUrl),
    imageCard: imageUrl(manifest.imageCard, row.id, publicUrl),
    heroImage: imageUrl(manifest.heroImage, row.id, publicUrl),
    executable: row.executable,
    executables: parseExecutables(row.executables),
    downloadUrl: downloadUrl(row.id, publicUrl),
    size: row.size,
    sha256: row.sha256,
    updatedAt: row.updated_at,
    steamAppId: row.steam_app_id,
    rawgId: row.rawg_id,
    steamGridDbId: row.steam_grid_db_id,
  };
}

/**
 * Full detail: the manifest exactly as exported (extra fields preserved), with
 * image fields rewritten to absolute URLs and size/sha256 added.
 */
export function toDetail(row: GameRow, manifest: Manifest, publicUrl: string): Record<string, unknown> {
  const detail: Record<string, unknown> = { ...manifest };
  for (const field of IMAGE_FIELDS) {
    detail[field] = imageUrl(manifest[field], row.id, publicUrl);
  }
  detail.downloadUrl = downloadUrl(row.id, publicUrl);
  detail.size = row.size;
  detail.sha256 = row.sha256;
  return detail;
}
