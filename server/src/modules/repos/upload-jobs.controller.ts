import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { games, repos, servers } from '@/db/schema';
import { NotFoundError } from '@/shared/errors';
import type { RepoIdParams, UploadRepoGameInput } from '@/modules/repos/repos.validation';
import type { UploadRepoServerInput } from '@/modules/repos/repos.servers.validation';
import { listRepoUploadJobs, startRepoServerUploadJob, startRepoUploadJob } from '@/modules/repos/upload-jobs.service';
import { parseServerId } from '@/modules/servers/parse-id';

async function findRepo(id: number) {
  const [repo] = await db.select().from(repos).where(eq(repos.id, id)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  return repo;
}

export async function createRepoUploadJob(req: Request, res: Response) {
  const { id } = req.params as unknown as RepoIdParams;
  const { gameId, target } = req.body as UploadRepoGameInput;
  const repo = await findRepo(id);
  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  if (!game) throw new NotFoundError('Game not found');
  const result = startRepoUploadJob(repo, game, target);
  res.status(202);
  return result;
}

export async function createRepoServerUploadJob(req: Request, res: Response) {
  const { id } = req.params as unknown as RepoIdParams;
  const { serverId, target } = req.body as UploadRepoServerInput;
  const repo = await findRepo(id);
  const [server] = await db.select({ id: servers.id, name: servers.name })
    .from(servers).where(eq(servers.id, parseServerId(serverId))).limit(1);
  if (!server) throw new NotFoundError('Server not found');
  const result = startRepoServerUploadJob(repo, server, target);
  res.status(202);
  return result;
}

export async function getRepoGameUploadJobs(req: Request, res: Response) {
  const { id } = req.params as unknown as RepoIdParams;
  await findRepo(id);
  res.setHeader('Cache-Control', 'no-store');
  return listRepoUploadJobs(id, 'game');
}

export async function getRepoUploadJobs(req: Request, res: Response) {
  const { id } = req.params as unknown as RepoIdParams;
  await findRepo(id);
  res.setHeader('Cache-Control', 'no-store');
  return listRepoUploadJobs(id);
}
