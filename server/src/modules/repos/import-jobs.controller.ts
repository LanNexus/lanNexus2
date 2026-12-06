import type { Request, Response } from 'express';
import { listRepoImportJobs, startRepoImportJob } from '@/modules/repos/import-jobs.service';
import type { StartRepoImportInput } from '@/modules/repos/repos.validation';

export async function getRepoImportJobs(_req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  return listRepoImportJobs();
}

export async function createRepoGameImportJob(req: Request, res: Response) {
  const { id, gameId } = req.params as unknown as { id: number; gameId: string };
  const { listedBytes, selectedRevision } = req.body as StartRepoImportInput;
  res.status(202);
  return startRepoImportJob(id, 'game', gameId, listedBytes, selectedRevision);
}

export async function createRepoServerImportJob(req: Request, res: Response) {
  const { id, serverId } = req.params as unknown as { id: number; serverId: string };
  const { listedBytes, selectedRevision } = req.body as StartRepoImportInput;
  res.status(202);
  return startRepoImportJob(id, 'server', serverId, listedBytes, selectedRevision);
}
