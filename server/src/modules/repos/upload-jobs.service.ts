import { env } from '@/config';
import type { Game, Repo, Server } from '@/db/schema';
import { AppError, ConflictError, ServiceUnavailableError } from '@/shared/errors';
import { ROLES } from '@/shared/permissions';
import { acquireTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';
import { broadcast } from '@/ws';
import { requireToken, uploadLocalGameToRepo } from '@/modules/repos/proxy.service';
import { reserveRepoUpload } from '@/modules/repos/upload-reservations';
import { logger } from '@/shared/utils/logger';
import { loadServerForExport } from '@/modules/servers/servers.export';
import { uploadLocalServerToRepo } from '@/modules/repos/servers.proxy';
import type { RepoUploadPreparation, RepoUploadProgress, UploadProgressOptions } from '@/modules/repos/multipart-upload';
import type { PublicationTarget } from '@/modules/repos/publication';

type UploadTarget =
  | { kind: 'game'; game: Game }
  | { kind: 'server'; server: Pick<Server, 'id' | 'name'> };

export type RepoUploadJob = ({
  kind: 'game';
  gameId: string;
  gameName: string;
} | {
  kind: 'server';
  serverId: string;
  serverName: string;
}) & {
  id: string;
  repoId: number;
  target?: PublicationTarget;
  status: 'running' | 'succeeded' | 'failed';
  phase: 'preparing' | 'uploading' | 'finalizing';
  preparation: RepoUploadPreparation | null;
  progress: RepoUploadProgress | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  error: { code: string; message: string; outcomeUnknown: boolean } | null;
};

// Intentionally process-local: a restart loses history and never replays work.
export const instanceId = crypto.randomUUID();
const jobs = new Map<string, RepoUploadJob>();
const MAX_JOBS = 100;

function publish(job: RepoUploadJob): void {
  try {
    const type = job.kind === 'game' ? 'repo:upload:updated' : 'repo:server-upload:updated';
    broadcast({ type, payload: { instanceId, job: structuredClone(job) } }, { roles: [ROLES.ADMIN] });
  } catch {
    // Progress delivery is best effort; polling remains authoritative.
  }
}

export function listRepoUploadJobs(repoId: number, kind?: RepoUploadJob['kind']): { instanceId: string; items: RepoUploadJob[] } {
  return { instanceId, items: structuredClone([...jobs.values()]
    .filter(job => job.repoId === repoId && (!kind || job.kind === kind)).reverse()) };
}

function update(jobId: string, changes: Partial<Pick<RepoUploadJob, 'phase' | 'preparation' | 'progress' | 'status' | 'finishedAt' | 'error'>>): void {
  const previous = jobs.get(jobId);
  if (!previous || previous.status !== 'running') return;
  const job = { ...previous, ...changes, revision: previous.revision + 1, updatedAt: new Date().toISOString() };
  jobs.set(jobId, job);
  publish(job);
}

async function run(jobId: string, repo: Repo, target: UploadTarget, publication: PublicationTarget | undefined, signal: AbortSignal, lease: TransferLease, releaseReservation: () => void): Promise<void> {
  let failure: RepoUploadJob['error'] = null;
  try {
    signal.throwIfAborted();
    const options: UploadProgressOptions & { lease: TransferLease; target?: PublicationTarget } = {
      lease,
      target: publication,
      onPhase(phase) {
        if (phase === 'finalizing' && jobs.get(jobId)?.phase !== phase) update(jobId, { phase });
      },
      onPreparation(preparation) {
        update(jobId, { preparation });
      },
      onProgress(progress) {
        update(jobId, { progress, phase: progress.sentBytes === progress.totalBytes ? 'finalizing' : 'uploading' });
      },
    };
    if (target.kind === 'game') {
      await uploadLocalGameToRepo(repo, target.game, signal, options);
    } else {
      const { server, game, configs, libraryFiles } = await loadServerForExport(target.server.id);
      try {
        await uploadLocalServerToRepo(repo, server, game, configs, signal, libraryFiles, options);
      } finally {
        await libraryFiles.release();
      }
    }
    signal.throwIfAborted();
  } catch (error) {
    const conflict = error instanceof ConflictError;
    const outcomeUnknown = !conflict && jobs.get(jobId)?.phase !== 'preparing';
    failure = {
      code: conflict ? 'CONFLICT' : signal.aborted ? 'UPLOAD_TIMEOUT' : 'UPLOAD_FAILED',
      message: conflict ? 'Repository version changed; refresh the target before trying again.' : outcomeUnknown
        ? `Upload could not be confirmed. Check the repository before trying again; the ${target.kind} may already have been uploaded.`
        : signal.aborted
          ? 'Upload preparation timed out. Try again later.'
          : `Upload preparation failed. Check the ${target.kind} files, repository settings, and available disk space before trying again.`,
      outcomeUnknown,
    };
    try {
      // Never log exception messages, stacks, URLs, credentials, or remote bodies.
      logger.warn('Repository upload failed', {
        jobId, repoId: repo.id, kind: target.kind, phase: jobs.get(jobId)?.phase,
        code: failure.code, outcomeUnknown,
        category: error instanceof AppError ? 'operational' : 'unexpected',
      });
    } catch {
      // Diagnostics must not prevent cleanup or the terminal job transition.
    }
  } finally {
    // The upload promise settles only after staged ZIP/artwork cleanup.
    try { lease.release(); }
    finally { releaseReservation(); }
  }
  update(jobId, { status: failure ? 'failed' : 'succeeded', finishedAt: new Date().toISOString(), error: failure });
}

export function startRepoUploadJob(repo: Repo, game: Game, publication?: PublicationTarget): { instanceId: string; job: RepoUploadJob } {
  return startUpload(repo, { kind: 'game', game }, publication);
}

export function startRepoServerUploadJob(repo: Repo, server: Pick<Server, 'id' | 'name'>, publication?: PublicationTarget): { instanceId: string; job: RepoUploadJob } {
  return startUpload(repo, { kind: 'server', server }, publication);
}

function startUpload(repo: Repo, target: UploadTarget, publication?: PublicationTarget): { instanceId: string; job: RepoUploadJob } {
  const targetId = target.kind === 'game' ? target.game.id : String(target.server.id);
  const existing = [...jobs.values()].find(job => job.repoId === repo.id && job.kind === target.kind &&
    job.status === 'running' && (job.kind === 'game' ? job.gameId : job.serverId) === targetId &&
    job.target?.itemId === publication?.itemId && job.target?.generation === publication?.generation &&
    job.target?.expectedLatestRevision === publication?.expectedLatestRevision);
  if (existing) return { instanceId, job: structuredClone(existing) };
  requireToken(repo);
  // Keep credentials and mutable input snapshots exclusively in the worker closure.
  const repoSnapshot = structuredClone(repo);
  const targetSnapshot = structuredClone(target);
  const publicationSnapshot = publication && structuredClone(publication);
  if (jobs.size >= MAX_JOBS && ![...jobs.values()].some(job => job.status !== 'running')) {
    throw new ServiceUnavailableError('Upload history is busy; try again later');
  }
  const releaseReservation = reserveRepoUpload(repo.id, targetId, target.kind, publicationSnapshot);
  let lease: TransferLease | undefined;
  try {
    lease = acquireTransferLease();
    const signal = AbortSignal.timeout(env.REPO_UPLOAD_TIMEOUT_MS);
    const now = new Date().toISOString();
    const job: RepoUploadJob = {
      ...(target.kind === 'game'
        ? { kind: 'game', gameId: targetId, gameName: target.game.name }
        : { kind: 'server', serverId: targetId, serverName: target.server.name }),
      id: crypto.randomUUID(), repoId: repo.id,
      ...(publicationSnapshot ? { target: publicationSnapshot } : {}),
      status: 'running', phase: 'preparing', preparation: null, progress: null, revision: 1,
      createdAt: now, updatedAt: now, finishedAt: null, error: null,
    };
    while (jobs.size >= MAX_JOBS) {
      const oldestTerminal = [...jobs.values()].find(item => item.status !== 'running');
      if (!oldestTerminal) break;
      jobs.delete(oldestTerminal.id);
    }
    jobs.set(job.id, job);
    publish(job);
    // No request signal: closing the browser must not cancel accepted work.
    const acceptedLease = lease;
    void Promise.resolve().then(() => run(job.id, repoSnapshot, targetSnapshot, publicationSnapshot, signal, acceptedLease, releaseReservation));
    return { instanceId, job: structuredClone(job) };
  } catch (error) {
    try { lease?.release(); }
    finally { releaseReservation(); }
    throw error;
  }
}
