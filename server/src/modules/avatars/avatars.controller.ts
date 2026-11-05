import type { Request, Response } from 'express';
import { BadRequestError } from '../../shared/errors';
import { generateAvatar } from './avatars.service';

type OutputFormat = 'svg' | 'png' | 'jpg';

/** Health / usage info. */
export function getUsage(_req: Request, res: Response) {
  res.type('json').json({
    usage: 'GET /api/v1/avatars/:style.svg|png|jpg?q=<base64url-encoded-json>',
    styles: ['avataaars'],
    example:
      '/api/v1/avatars/avataaars.svg?q=eyJzZWVkIjoiSm9obiIsImJhY2tncm91bmRDb2xvciI6WyJiNmUzZjQiXX0',
  });
}

/**
 * Generate and return an avatar image.
 *
 * This handler sends the response directly (binary or SVG) and returns undefined
 * so the async router's auto-JSON-serialization is skipped.
 */
export async function serveAvatar(req: Request, res: Response): Promise<void> {
  const style = req.params.style as string;
  const format = getFormatFromExtension(req.path);

  if (!format) {
    throw new BadRequestError('Invalid format — use .svg, .png, or .jpg');
  }

  const result = await generateAvatar({
    format,
    style,
    rawQ: req.query.q,
  });

  // Avatars are deterministic for a given `q` value — cache aggressively
  res.set('Cache-Control', 'public, max-age=86400'); // 24 hours
  res.type(result.contentType).send(result.body);
}

/** Extract the output format from the URL path extension. */
function getFormatFromExtension(path: string): OutputFormat | null {
  if (path.endsWith('.svg')) return 'svg';
  if (path.endsWith('.png')) return 'png';
  if (path.endsWith('.jpg')) return 'jpg';
  return null;
}
