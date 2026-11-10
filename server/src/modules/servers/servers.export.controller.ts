import type { Request, Response } from 'express';
import { BadRequestError } from '../../shared/errors';
import { broadcast } from '../../ws';
import { parseServerId } from './parse-id';
import { ServerResource } from './servers.resource';
import { exportServer, importServer, loadServerForExport } from './servers.export';

export async function exportServerController(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const { server, game, configs } = await loadServerForExport(id);
  const { buffer, filename } = exportServer(server, game, configs);

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', buffer.length.toString());
  res.status(200);
  res.end(buffer);
}

export async function importServerController(req: Request, res: Response) {
  const file = req.file;
  if (!file) throw new BadRequestError('No import file uploaded');

  const server = await importServer(file);
  const resource = ServerResource.make(server);
  broadcast({ type: 'server:created', payload: resource as never });

  res.status(201);
  return resource;
}
