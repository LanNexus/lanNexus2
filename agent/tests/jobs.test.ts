import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendJob,
  isInstalled,
  jobsFilePath,
  loadJobs,
  markInstalled,
  markJob,
  type Job,
} from '../src/core/jobs';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-jobs-'));
  tempDirs.push(dir);
  return dir;
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    gameServerId: '42',
    operation: 'install',
    payload: { archive: 'http://localhost:3000/uploads/archive.zip' },
    receivedAt: '2026-01-01T00:00:00.000Z',
    status: 'pending',
    ...overrides,
  };
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('job queue', () => {
  it('appends and loads a job', () => {
    const dir = makeTempDir();
    const job = makeJob();

    appendJob(dir, job);

    expect(loadJobs(dir)).toEqual([job]);
  });

  it('returns an empty list when no jobs file exists', () => {
    const dir = makeTempDir();
    expect(loadJobs(dir)).toEqual([]);
  });

  it('skips malformed lines and keeps well-formed jobs', () => {
    const dir = makeTempDir();
    const job = makeJob({ id: 'good-job' });
    writeFileSync(jobsFilePath(dir), `not json at all\n${JSON.stringify(job)}\n`, 'utf8');

    const jobs = loadJobs(dir);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe('good-job');
  });

  it('skips lines that do not match the job schema', () => {
    const dir = makeTempDir();
    writeFileSync(
      jobsFilePath(dir),
      `${JSON.stringify({ id: 'missing-fields' })}\n${JSON.stringify(makeJob())}\n`,
      'utf8',
    );

    const jobs = loadJobs(dir);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe('job-1');
  });

  it('updates a job status in place', () => {
    const dir = makeTempDir();
    appendJob(dir, makeJob());
    appendJob(dir, makeJob({ id: 'job-2', operation: 'start' }));

    markJob(dir, 'job-1', 'running');

    const jobs = loadJobs(dir);
    expect(jobs.find((job) => job.id === 'job-1')?.status).toBe('running');
    expect(jobs.find((job) => job.id === 'job-2')?.status).toBe('pending');
  });

  it('ignores markJob for an unknown job id', () => {
    const dir = makeTempDir();
    appendJob(dir, makeJob());

    expect(() => markJob(dir, 'missing', 'running')).not.toThrow();
    expect(loadJobs(dir)[0]!.status).toBe('pending');
  });
});

describe('installed flags', () => {
  it('records and clears an installed game server id', () => {
    const dir = makeTempDir();

    expect(isInstalled(dir, '42')).toBe(false);

    markInstalled(dir, '42', true);
    expect(isInstalled(dir, '42')).toBe(true);

    markInstalled(dir, '42', false);
    expect(isInstalled(dir, '42')).toBe(false);
  });

  it('keeps multiple installed ids', () => {
    const dir = makeTempDir();
    markInstalled(dir, '1', true);
    markInstalled(dir, '2', true);

    expect(isInstalled(dir, '1')).toBe(true);
    expect(isInstalled(dir, '2')).toBe(true);

    markInstalled(dir, '1', false);
    expect(isInstalled(dir, '1')).toBe(false);
    expect(isInstalled(dir, '2')).toBe(true);
  });
});
