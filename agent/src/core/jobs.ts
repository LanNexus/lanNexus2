import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const jobOperationSchema = z.enum(['install', 'uninstall', 'start', 'stop']);
const jobStatusSchema = z.enum(['pending', 'running', 'completed', 'failed']);

export type JobOperation = z.infer<typeof jobOperationSchema>;
export type JobStatus = z.infer<typeof jobStatusSchema>;

export interface Job {
  id: string;
  gameServerId: string;
  operation: JobOperation;
  payload: Record<string, unknown>;
  receivedAt: string;
  status: JobStatus;
}

const jobSchema = z.object({
  id: z.string().min(1),
  gameServerId: z.string().min(1),
  operation: jobOperationSchema,
  payload: z.record(z.unknown()),
  receivedAt: z.string().min(1),
  status: jobStatusSchema,
});

export function jobsFilePath(dataDir: string): string {
  return join(dataDir, 'jobs.jsonl');
}

/** Append a job as one JSON line. */
export function appendJob(dataDir: string, job: Job): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  appendFileSync(jobsFilePath(dataDir), `${JSON.stringify(job)}\n`, 'utf8');
}

/** Load every well-formed job from the JSONL file, skipping bad lines. */
export function loadJobs(dataDir: string): Job[] {
  const file = jobsFilePath(dataDir);
  if (!existsSync(file)) return [];

  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    return [];
  }

  const jobs: Job[] = [];
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const result = jobSchema.safeParse(parsed);
      if (result.success) jobs.push(result.data);
    } catch {
      // Skip malformed lines.
    }
  }
  return jobs;
}

/** Rewrite a job's status in place, leaving malformed lines untouched. */
export function markJob(dataDir: string, jobId: string, status: JobStatus): void {
  const file = jobsFilePath(dataDir);
  if (!existsSync(file)) return;

  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    return;
  }

  const lines = content.split('\n');
  let changed = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined || line.trim() === '') continue;

    try {
      const parsed: unknown = JSON.parse(line);
      const result = jobSchema.safeParse(parsed);
      if (result.success && result.data.id === jobId) {
        lines[i] = JSON.stringify({ ...result.data, status });
        changed = true;
        break;
      }
    } catch {
      // Leave malformed lines untouched.
    }
  }

  if (!changed) return;

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(file, lines.join('\n'), 'utf8');
}

export function installedFilePath(dataDir: string): string {
  return join(dataDir, 'installed.json');
}

function loadInstalled(dataDir: string): string[] {
  const file = installedFilePath(dataDir);
  if (!existsSync(file)) return [];

  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

/** Whether a game server id is recorded as installed locally. */
export function isInstalled(dataDir: string, gameServerId: string): boolean {
  return loadInstalled(dataDir).includes(gameServerId);
}

/** Record or clear a game server's installed flag. */
export function markInstalled(dataDir: string, gameServerId: string, installed: boolean): void {
  const ids = loadInstalled(dataDir);
  const next = installed
    ? Array.from(new Set([...ids, gameServerId]))
    : ids.filter((id) => id !== gameServerId);

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(installedFilePath(dataDir), `${JSON.stringify(next, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}
