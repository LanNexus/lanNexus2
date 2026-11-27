import type { TransferLease } from '@/shared/utils/transfer-admission';
import type { RepoDownloadProgress } from '@/modules/repos/importer/remote-fetch';

export type RepoImportProgress =
  | { phase: 'downloading'; name: string }
  | { phase: 'downloading'; download: RepoDownloadProgress }
  | { phase: 'extracting' };

export interface RepoImportOptions {
  lease: TransferLease;
  listedBytes?: number;
  onProgress: (progress: RepoImportProgress) => void;
}
