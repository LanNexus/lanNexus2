import type { Request, Response } from 'express';
import { BadRequestError } from '../../shared/errors';
import { broadcast } from '../../ws';
import { parseServerId } from './parse-id';
import { ServerResource } from './servers.resource';
import { exportServer, importServer, loadServerForExport } from './servers.export';
import { sendZip } from '@/shared/utils/zip-export';
import { withTransferCancellation } from '@/shared/utils/transfer-cancellation';
import { getIngestionLease, getIngestionSignal } from '@/middleware/ingestion';

export async function exportServerController(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const { server, game, configs, libraryFiles } = await loadServerForExport(id);
  try {
    await sendZip(exportServer(server, game, configs, libraryFiles), res);
  } finally {
    await libraryFiles.release();
  }
}

export async function importServerController(req: Request, res: Response) {
  const file = req.file;
  if (!file) throw new BadRequestError('No import file uploaded');

  const server = await withTransferCancellation(req, res, signal => {
    const ingestionSignal = getIngestionSignal(req);
    return importServer(file, ingestionSignal ? AbortSignal.any([signal, ingestionSignal]) : signal, getIngestionLease(req));
  });
  const resource = ServerResource.make(server);
  broadcast({ type: 'server:created', payload: resource as never });

  res.status(201);
  return resource;
}
