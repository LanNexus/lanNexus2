import type { TransferLease } from '@/shared/utils/transfer-admission';
import type { RepoDownloadProgress } from '@/modules/repos/importer/remote-fetch';
import type { RepoRevisionSelection } from '@/modules/repos/importer/revision-selection';

export type RepoImportProgress =
  | { phase: 'downloading'; name: string }
  | { phase: 'downloading'; download: RepoDownloadProgress }
  | { phase: 'extracting' };

export interface RepoImportOptions {
  lease: TransferLease;
  listedBytes?: number;
  selectedRevision?: RepoRevisionSelection;
  onProgress: (progress: RepoImportProgress) => void;
}
