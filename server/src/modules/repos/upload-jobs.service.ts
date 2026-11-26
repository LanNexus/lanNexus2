import { env } from '@/config';
import type { Game, Repo } from '@/db/schema';
import { AppError, ServiceUnavailableError } from '@/shared/errors';
import { ROLES } from '@/shared/permissions';
import { acquireTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';
import { broadcast } from '@/ws';
import { requireToken, uploadLocalGameToRepo } from '@/modules/repos/proxy.service';
import { reserveRepoUpload } from '@/modules/repos/upload-reservations';
import { logger } from '@/shared/utils/logger';

export interface RepoUploadJob {
  id: string;
  repoId: number;
  gameId: string;
  gameName: string;
  status: 'running' | 'succeeded' | 'failed';
  phase: 'preparing' | 'uploading' | 'finalizing';
  revision: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  error: { code: string; message: string; outcomeUnknown: boolean } | null;
}

// Intentionally process-local: a restart loses history and never replays work.
export const instanceId = crypto.randomUUID();
const jobs = new Map<string, RepoUploadJob>();
const MAX_JOBS = 100;

function publish(job: RepoUploadJob): void {
  try {
    broadcast({ type: 'repo:upload:updated', payload: { instanceId, job: structuredClone(job) } }, { roles: [ROLES.ADMIN] });
  } catch {
    // Progress delivery is best effort; polling remains authoritative.
  }
}

export function listRepoUploadJobs(repoId: number): { instanceId: string; items: RepoUploadJob[] } {
  return { instanceId, items: structuredClone([...jobs.values()].filter(job => job.repoId === repoId).reverse()) };
}

function activeJob(repoId: number, gameId: string): RepoUploadJob | undefined {
  return [...jobs.values()].find(job => job.repoId === repoId && job.gameId === gameId && job.status === 'running');
}

function update(jobId: string, changes: Partial<RepoUploadJob>): void {
  const previous = jobs.get(jobId);
  if (!previous || previous.status !== 'running') return;
  const job = { ...previous, ...changes, revision: previous.revision + 1, updatedAt: new Date().toISOString() };
  jobs.set(jobId, job);
  publish(job);
}

async function run(jobId: string, repo: Repo, game: Game, signal: AbortSignal, lease: TransferLease, releaseReservation: () => void): Promise<void> {
  let failure: RepoUploadJob['error'] = null;
  try {
    signal.throwIfAborted();
    await uploadLocalGameToRepo(repo, game, signal, {
      lease,
      onPhase(phase) {
        const job = jobs.get(jobId);
        if (job?.phase !== phase) update(jobId, { phase });
      },
    });
    signal.throwIfAborted();
  } catch (error) {
    const outcomeUnknown = jobs.get(jobId)?.phase !== 'preparing';
    failure = {
      code: signal.aborted ? 'UPLOAD_TIMEOUT' : 'UPLOAD_FAILED',
      message: outcomeUnknown
        ? 'Upload could not be confirmed. Check the repository before trying again; the game may already have been uploaded.'
        : signal.aborted
          ? 'Upload preparation timed out. Try again later.'
          : 'Upload preparation failed. Check the game files, repository settings, and available disk space before trying again.',
      outcomeUnknown,
    };
    try {
      // Never log exception messages, stacks, URLs, credentials, or remote bodies.
      logger.warn('Repository game upload failed', {
        jobId, repoId: repo.id, phase: jobs.get(jobId)?.phase,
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

export function startRepoUploadJob(repo: Repo, game: Game): { instanceId: string; job: RepoUploadJob } {
  const existing = activeJob(repo.id, game.id);
  if (existing) return { instanceId, job: structuredClone(existing) };
  requireToken(repo);
  // Keep credentials and mutable input snapshots exclusively in the worker closure.
  const repoSnapshot = structuredClone(repo);
  const gameSnapshot = structuredClone(game);
  if (jobs.size >= MAX_JOBS && ![...jobs.values()].some(job => job.status !== 'running')) {
    throw new ServiceUnavailableError('Upload history is busy; try again later');
  }
  const releaseReservation = reserveRepoUpload(repo.id, game.id);
  let lease: TransferLease | undefined;
  try {
    lease = acquireTransferLease();
    const signal = AbortSignal.timeout(env.REPO_UPLOAD_TIMEOUT_MS);
    const now = new Date().toISOString();
    const job: RepoUploadJob = {
      id: crypto.randomUUID(), repoId: repo.id, gameId: game.id, gameName: game.name,
      status: 'running', phase: 'preparing', revision: 1,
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
    void Promise.resolve().then(() => run(job.id, repoSnapshot, gameSnapshot, signal, acceptedLease, releaseReservation));
    return { instanceId, job: structuredClone(job) };
  } catch (error) {
    try { lease?.release(); }
    finally { releaseReservation(); }
    throw error;
  }
}
