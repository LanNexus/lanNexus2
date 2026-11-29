import type { Request, Response } from 'express';
import { readIntegrations, updateIntegrations } from '@/modules/integrations/integrations.service';
import type { UpdateIntegrationsInput } from '@/modules/integrations/integrations.validation';

export async function getIntegrations(_req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  return readIntegrations();
}

export async function saveIntegrations(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  return updateIntegrations(req.body as UpdateIntegrationsInput);
}
