import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { games, repos } from '@/db/schema';
import { NotFoundError } from '@/shared/errors';
import type { RepoIdParams, UploadRepoGameInput } from '@/modules/repos/repos.validation';
import { listRepoUploadJobs, startRepoUploadJob } from '@/modules/repos/upload-jobs.service';

async function findRepo(id: number) {
  const [repo] = await db.select().from(repos).where(eq(repos.id, id)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  return repo;
}

export async function createRepoUploadJob(req: Request, res: Response) {
  const { id } = req.params as unknown as RepoIdParams;
  const { gameId } = req.body as UploadRepoGameInput;
  const repo = await findRepo(id);
  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  if (!game) throw new NotFoundError('Game not found');
  const result = startRepoUploadJob(repo, game);
  res.status(202);
  return result;
}

export async function getRepoUploadJobs(req: Request) {
  const { id } = req.params as unknown as RepoIdParams;
  await findRepo(id);
  return listRepoUploadJobs(id);
}
