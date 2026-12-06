import { eq } from 'drizzle-orm';
import { env } from '@/config';
import { db } from '@/db/client';
import { repos } from '@/db/schema';
import { AppError, ConflictError, NotFoundError, ServiceUnavailableError } from '@/shared/errors';
import { ROLES } from '@/shared/permissions';
import { logger } from '@/shared/utils/logger';
import { acquireTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';
import { broadcast } from '@/ws';
import { importGameFromRepo } from '@/modules/repos/importer/importer.service';
import { importServerFromRepo } from '@/modules/repos/importer/servers.importer';
import type { RepoDownloadProgress } from '@/modules/repos/importer/remote-fetch';
import type { RepoRevisionSelection } from '@/modules/repos/importer/revision-selection';

export interface RepoImportJob {
  id: string;
  repoId: number;
  repoName: string;
  kind: 'game' | 'server';
  remoteId: string;
  selectedRevision: RepoRevisionSelection | null;
  name: string | null;
  status: 'running' | 'succeeded' | 'failed';
  phase: 'preparing' | 'downloading' | 'extracting';
  download: RepoDownloadProgress | null;
  localId: string | null;
  error: string | null;
  revision: number;
}

const instanceId = crypto.randomUUID();
const jobs = new Map<string, RepoImportJob>();
const MAX_JOBS = 100;

export function listRepoImportJobs() {
  return { instanceId, items: [...jobs.values()].reverse() };
}

function save(job: RepoImportJob) {
  jobs.set(job.id, job);
  try {
    broadcast({ type: 'repo:import:updated', payload: { instanceId, job } }, { roles: [ROLES.ADMIN] });
  } catch {
    // A fresh snapshot can recover missed updates.
  }
}

async function run(initialJob: RepoImportJob, lease: TransferLease, signal: AbortSignal, listedBytes?: number) {
  let job = initialJob;
  function update(changes: Partial<RepoImportJob>) {
    job = { ...job, ...changes, revision: job.revision + 1 };
    save(job);
  }

  let result: Partial<RepoImportJob>;
  try {
    const importFromRepo = job.kind === 'game' ? importGameFromRepo : importServerFromRepo;
    const imported = await importFromRepo(job.repoId, job.remoteId, signal, {
      lease,
      listedBytes,
      selectedRevision: job.selectedRevision ?? undefined,
      onProgress(progress) {
        if (progress.phase === 'extracting') update({ phase: progress.phase, download: null });
        else update(progress);
      },
    });
    result = { status: 'succeeded', localId: String(imported.id) };
  } catch (error) {
    let message = 'The import could not be completed. Check the local library before retrying.';
    if (signal.aborted) message = 'The import timed out.';
    else if (error instanceof AppError && error.statusCode !== 500) message = error.message;
    result = { status: 'failed', error: message };
    logger.warn('Repository import failed', { jobId: job.id, repoId: job.repoId, phase: job.phase });
  } finally {
    lease.release();
  }
  update(result);
}

export async function startRepoImportJob(repoId: number, kind: RepoImportJob['kind'], remoteId: string, listedBytes?: number, selectedRevision?: RepoRevisionSelection) {
  const existing = [...jobs.values()].find(job =>
    job.repoId === repoId && job.kind === kind && job.remoteId === remoteId && job.status === 'running',
  );
  if (existing) {
    const previous = existing.selectedRevision;
    if ((previous === null) !== (selectedRevision === undefined) || (previous && selectedRevision &&
      (previous.generation !== selectedRevision.generation || previous.revision !== selectedRevision.revision ||
       previous.sha256 !== selectedRevision.sha256 || previous.size !== selectedRevision.size))) {
      throw new ConflictError('Another revision of this item is already importing');
    }
    return { instanceId, job: existing };
  }

  // Synchronous lookup and admission keep concurrent starts for one target atomic.
  const repo = db.select({ name: repos.name }).from(repos).where(eq(repos.id, repoId)).get();
  if (!repo) throw new NotFoundError('Repository not found');
  const oldestTerminal = jobs.size >= MAX_JOBS
    ? [...jobs.values()].find(job => job.status !== 'running')
    : undefined;
  if (jobs.size >= MAX_JOBS && !oldestTerminal) {
    throw new ServiceUnavailableError('Import history is busy; try again later');
  }
  const signal = AbortSignal.timeout(env.REPO_IMPORT_TIMEOUT_MS);
  const lease = acquireTransferLease();
  if (oldestTerminal) jobs.delete(oldestTerminal.id);

  const job: RepoImportJob = {
    id: crypto.randomUUID(), repoId, repoName: repo.name, kind, remoteId, selectedRevision: selectedRevision ?? null, name: null,
    status: 'running', phase: 'preparing', download: null, localId: null, error: null, revision: 1,
  };
  save(job);
  // The transfer is owned by the job rather than the browser request.
  void run(job, lease, signal, listedBytes);
  return { instanceId, job };
}
