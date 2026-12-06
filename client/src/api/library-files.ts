import type { AxiosProgressEvent } from 'axios';
import { api } from './axios';
import type { PaginationMeta } from './games';

export type LibraryFileOS = 'windows' | 'linux' | 'macos' | 'any';

export const libraryFileOSLabels: Record<LibraryFileOS, string> = {
  windows: 'Windows', linux: 'Linux', macos: 'macOS', any: 'Any OS',
};
export const libraryFileOSOptions = Object.entries(libraryFileOSLabels).map(([value, label]) => ({ value, label }));

export interface LibraryFile {
  id: number;
  name: string;
  description: string;
  os: LibraryFileOS;
  size: number;
  sha1: string | null;
  createdAt: string;
  downloadUrl: string;
}

export interface FiledLibraryFile extends LibraryFile {
  folderId: number | null;
  notForDistribution: boolean;
}

export interface ManagedLibraryFile extends FiledLibraryFile {
  sourceUrl: string | null;
}

export interface LibraryFolder {
  id: number;
  name: string;
  parentId: number | null;
}

export interface BrowserLibraryFolder {
  name: string;
  fileIds: number[];
}

export interface LibraryFileListItem extends FiledLibraryFile {
  usage: {
    games: { id: string; name: string; icon: string | null }[];
    servers: { id: number; name: string; icon: string | null }[];
  };
}

export type LibraryZipEntry = { name: string; kind: 'folder' } | { name: string; kind: 'file'; size: number };
export type LibraryZipBrowseResult = {
  file: FiledLibraryFile;
} & ({
  contents: { path: string; items: LibraryZipEntry[]; skipped: number; meta: PaginationMeta };
  message?: never;
} | { contents: null; message: string });

export type LibraryFileTarget = { kind: 'game'; id: string } | { kind: 'server'; id: number };

export type LibraryFileAttachment = Pick<LibraryFile, 'id' | 'name' | 'description' | 'os' | 'size'> & {
  originalFilename: string;
  downloadUrl?: string;
  notForDistribution?: boolean;
};

function attachmentPath(target: LibraryFileTarget) {
  return `/${target.kind === 'game' ? 'games' : 'servers'}/${encodeURIComponent(target.id)}/library-files`;
}

export async function listAttachedLibraryFiles(target: LibraryFileTarget, signal?: AbortSignal) {
  const { data } = await api.get<{ items: LibraryFileAttachment[] }>(attachmentPath(target), { signal });
  return data;
}

export async function attachLibraryFile(target: LibraryFileTarget, fileId: number) {
  const { data } = await api.put<LibraryFileAttachment>(`${attachmentPath(target)}/${fileId}`);
  return data;
}

export async function detachLibraryFile(target: LibraryFileTarget, fileId: number) {
  await api.delete(`${attachmentPath(target)}/${fileId}`);
}

export async function listLibraryFiles(
  params: { page: number; perPage?: number; search?: string; os?: LibraryFileOS; gameId?: string; serverId?: number; folderId?: number },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ items: LibraryFileListItem[]; meta: PaginationMeta }>(
    '/library-files', { params, signal },
  );
  return data;
}

export async function listLibraryFileFilterOptions(signal?: AbortSignal) {
  const { data } = await api.get<LibraryFileListItem['usage']>('/library-files/filter-options', { signal });
  return data;
}

export function libraryFileIconUrl(id: number) {
  return `${api.defaults.baseURL}/library-files/${id}/icon`;
}

export async function getLibraryFile(id: number, signal?: AbortSignal) {
  const { data } = await api.get<ManagedLibraryFile>(`/library-files/${id}`, { signal });
  return data;
}

export async function browseLibraryFile(id: number, path: string, page: number, signal?: AbortSignal) {
  const { data } = await api.get<LibraryZipBrowseResult>(`/library-files/${id}/contents`, {
    params: { path: path || undefined, page, perPage: 50 }, signal,
  });
  return data;
}

const foldersPath = '/library-files/folders';

export async function listLibraryFolders() {
  const { data } = await api.get<{ items: LibraryFolder[] }>(foldersPath);
  return data.items;
}

export async function createLibraryFolder(name: string, parentId: number | null) {
  const { data } = await api.post<LibraryFolder>(foldersPath, { name, parentId });
  return data;
}

export async function renameLibraryFolder(id: number, name: string) {
  const { data } = await api.patch<LibraryFolder>(`${foldersPath}/${id}`, { name });
  return data;
}

export async function deleteLibraryFolder(id: number) {
  await api.delete(`${foldersPath}/${id}`);
}

export async function importBrowserLibraryFolders(folders: BrowserLibraryFolder[]) {
  await api.post(`${foldersPath}/import`, { folders });
}

type LibraryFileDetails = Pick<LibraryFile, 'name' | 'description' | 'os'> & {
  folderId?: number | null;
  notForDistribution?: boolean;
};
type TransferOptions = { signal?: AbortSignal; onUploadProgress?: (event: AxiosProgressEvent) => void };

export function uploadLibraryFile(input: LibraryFileDetails & { file: File }, options: TransferOptions = {}) {
  return saveLibraryFile('post', '/library-files', input, options);
}

export function updateLibraryFile(id: number, input: Partial<LibraryFileDetails> & { file?: File }, options: TransferOptions = {}) {
  return saveLibraryFile('patch', `/library-files/${id}`, input, options);
}

export async function deleteLibraryFile(id: number, signal?: AbortSignal) {
  await api.delete(`/library-files/${id}`, { signal });
}

export async function deleteUnlinkedLibraryFiles() {
  const { data } = await api.delete<{ deleted: number }>('/library-files/unlinked');
  return data;
}

export async function getUnlinkedLibraryFileCount() {
  const { data } = await api.get<{ count: number }>('/library-files/unlinked/count');
  return data;
}

export async function importLibraryFile(input: Partial<LibraryFileDetails> & { sourceUrl: string }, signal?: AbortSignal) {
  const { data } = await api.post<ManagedLibraryFile>('/library-files/import', input, { signal, timeout: 0 });
  return data;
}

async function saveLibraryFile(
  method: 'post' | 'patch',
  url: string,
  input: Partial<LibraryFileDetails> & { file?: File },
  options: TransferOptions,
) {
  const body = new FormData();
  if (input.file) body.append('file', input.file);
  if (input.name !== undefined) body.append('name', input.name.trim());
  if (input.description !== undefined) body.append('description', input.description.trim());
  if (input.os !== undefined) body.append('os', input.os);
  if (input.folderId !== undefined) body.append('folderId', String(input.folderId));
  if (input.notForDistribution !== undefined) body.append('notForDistribution', String(input.notForDistribution));
  const { data } = await api.request<ManagedLibraryFile>({
    method,
    url,
    data: body,
    // Let the browser set the multipart boundary, overriding the JSON default.
    headers: { 'Content-Type': undefined },
    signal: options.signal,
    onUploadProgress: options.onUploadProgress,
    timeout: 0,
  });
  return data;
}
