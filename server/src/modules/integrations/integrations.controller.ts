import type { Request, Response } from 'express';
import { readIntegrations, updateIntegrations } from '@/modules/integrations/integrations.service';
import type { UpdateIntegrationsInput } from '@/modules/integrations/integrations.validation';
import { ForbiddenError } from '@/shared/errors';

export async function getIntegrations(_req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  return readIntegrations();
}

export async function saveIntegrations(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  const input = req.body as UpdateIntegrationsInput;
  if ((input.cloudDiscordClientId !== undefined || input.cloudDiscordClientSecret !== undefined) && req.sessionKind !== 'web') {
    throw new ForbiddenError('A web administrator session is required to configure Cloud Discord');
  }
  return updateIntegrations(input);
}
