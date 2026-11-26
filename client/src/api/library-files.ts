import type { AxiosProgressEvent } from 'axios';
import { api } from './axios';
import type { PaginationMeta } from './games';

export type LibraryFileOS = 'windows' | 'linux' | 'macos' | 'any';

export interface LibraryFile {
  id: number;
  name: string;
  description: string;
  os: LibraryFileOS;
  size: number;
  createdAt: string;
  downloadUrl: string;
}

export type LibraryFileTarget = { kind: 'game'; id: string } | { kind: 'server'; id: number };

function attachmentPath(target: LibraryFileTarget) {
  return `/${target.kind === 'game' ? 'games' : 'servers'}/${encodeURIComponent(target.id)}/library-files`;
}

export async function listAttachedLibraryFiles(target: LibraryFileTarget, signal?: AbortSignal) {
  const { data } = await api.get<{ items: LibraryFile[] }>(attachmentPath(target), { signal });
  return data;
}

export async function attachLibraryFile(target: LibraryFileTarget, fileId: number) {
  const { data } = await api.put<LibraryFile>(`${attachmentPath(target)}/${fileId}`);
  return data;
}

export async function detachLibraryFile(target: LibraryFileTarget, fileId: number) {
  await api.delete(`${attachmentPath(target)}/${fileId}`);
}

export async function listLibraryFiles(
  params: { page: number; perPage?: number; search?: string; os?: LibraryFileOS },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ items: LibraryFile[]; meta: PaginationMeta }>(
    '/library-files', { params, signal },
  );
  return data;
}

export async function uploadLibraryFile(
  input: { file: File; name: string; description: string; os: LibraryFileOS },
  options: { signal?: AbortSignal; onUploadProgress?: (event: AxiosProgressEvent) => void } = {},
) {
  const body = new FormData();
  body.append('file', input.file);
  body.append('name', input.name.trim());
  body.append('description', input.description.trim());
  body.append('os', input.os);
  const { data } = await api.post<LibraryFile>('/library-files', body, {
    // Let the browser set the multipart boundary, overriding the JSON default.
    headers: { 'Content-Type': undefined },
    signal: options.signal,
    onUploadProgress: options.onUploadProgress,
    timeout: 0,
  });
  return data;
}
