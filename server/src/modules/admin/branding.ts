import type { Request, Response } from 'express';
import multer from 'multer';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { serverIdentity } from '@/db/schema';
import { BadRequestError } from '@/shared/errors';
import { Resvg } from '@resvg/resvg-js';
import { z } from 'zod';
import { env } from '@/config';

const LOGO_KEY = 'branding.logo';
const NAME_KEY = 'branding.name';
export const brandingSchema = z.object({
  signInName: z.string().trim().max(255).nullable(),
});
export type BrandingInput = z.infer<typeof brandingSchema>;
export const uploadBrandingLogo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 },
}).single('logo');

export function getBranding() {
  const logo = db.select().from(serverIdentity).where(eq(serverIdentity.key, LOGO_KEY)).get();
  const name = db.select().from(serverIdentity).where(eq(serverIdentity.key, NAME_KEY)).get();
  return { logoUrl: logo?.value ?? null, signInName: name?.value ?? null };
}

export function getSignInBranding() {
  const branding = getBranding();
  return { serverName: branding.signInName ?? env.SERVER_NAME, logoUrl: branding.logoUrl };
}

export async function saveBranding(req: Request) {
  const input = req.body as BrandingInput;
  if (input.signInName) {
    db.insert(serverIdentity).values({ key: NAME_KEY, value: input.signInName })
      .onConflictDoUpdate({ target: serverIdentity.key, set: { value: input.signInName } }).run();
  } else {
    db.delete(serverIdentity).where(eq(serverIdentity.key, NAME_KEY)).run();
  }
  return getBranding();
}

function imageMime(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  throw new BadRequestError('Invalid logo image. Use PNG, JPEG, WebP, GIF, or SVG.');
}

export async function saveBrandingLogo(req: Request, res: Response) {
  if (!req.file) throw new BadRequestError('Choose a logo image to upload.');
  let bytes = req.file.buffer;
  let mime: string;
  const svg = bytes.toString('utf8');
  if (/<svg(?:\s|>)/i.test(svg)) {
    let renderer: Resvg;
    try {
      renderer = new Resvg(bytes);
    } catch {
      throw new BadRequestError('Invalid SVG logo. Upload a valid SVG document.');
    }
    if (renderer.width > 2048 || renderer.height > 2048) {
      throw new BadRequestError('SVG logo dimensions must not exceed 2048 by 2048 pixels.');
    }
    if (renderer.imagesToResolve().length > 0) {
      throw new BadRequestError('SVG logos must not reference external images. Embed images in the SVG instead.');
    }
    try {
      bytes = renderer.render().asPng();
    } catch {
      throw new BadRequestError('Unable to render SVG logo. Upload a simpler SVG or a PNG image.');
    }
    mime = 'image/png';
  } else {
    mime = imageMime(bytes);
  }
  const value = `data:${mime};base64,${bytes.toString('base64')}`;
  db.insert(serverIdentity).values({ key: LOGO_KEY, value })
    .onConflictDoUpdate({ target: serverIdentity.key, set: { value } }).run();
  res.status(200);
  return getBranding();
}

export async function removeBrandingLogo(_req: Request, res: Response) {
  db.delete(serverIdentity).where(eq(serverIdentity.key, LOGO_KEY)).run();
  res.status(204);
}
