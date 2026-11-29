import type { Request, Response } from 'express';
import multer from 'multer';
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/db/client';
import { serverIdentity } from '@/db/schema';
import { BadRequestError } from '@/shared/errors';
import { rasterizeSvgLogo } from '@/shared/utils/svg-logo';
import { z } from 'zod';
import { env } from '@/config';

const LOGO_KEY = 'branding.logo';
const NAME_KEY = 'branding.name';
const SLOGAN_KEY = 'branding.slogan';
const DESCRIPTION_KEY = 'branding.description';
export const brandingSchema = z.object({
  signInName: z.string().trim().max(255).nullish(),
  slogan: z.string().trim().max(120).nullish(),
  description: z.string().trim().max(2000).nullish(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: 'Provide at least one branding field.',
});
export type BrandingInput = z.infer<typeof brandingSchema>;
export const uploadBrandingLogo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 },
}).single('logo');

export function getBrandingLogo() {
  const logo = db.select().from(serverIdentity).where(eq(serverIdentity.key, LOGO_KEY)).get();
  return { logoUrl: logo?.value ?? null };
}

export function getBrandingText() {
  const rows = db.select().from(serverIdentity)
    .where(inArray(serverIdentity.key, [SLOGAN_KEY, DESCRIPTION_KEY])).all();
  return {
    slogan: rows.find((row) => row.key === SLOGAN_KEY)?.value ?? null,
    description: rows.find((row) => row.key === DESCRIPTION_KEY)?.value ?? null,
  };
}

function getSignInName() {
  return db.select().from(serverIdentity).where(eq(serverIdentity.key, NAME_KEY)).get()?.value ?? null;
}

export function getBranding() {
  return { ...getBrandingLogo(), signInName: getSignInName(), ...getBrandingText() };
}

export function getSignInBranding() {
  return { serverName: getSignInName() ?? env.SERVER_NAME, ...getBrandingLogo() };
}

export async function saveBranding(req: Request) {
  const input = req.body as BrandingInput;
  const values = {
    [NAME_KEY]: input.signInName,
    [SLOGAN_KEY]: input.slogan,
    [DESCRIPTION_KEY]: input.description,
  };
  return db.transaction((tx) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      if (value) {
        tx.insert(serverIdentity).values({ key, value })
          .onConflictDoUpdate({ target: serverIdentity.key, set: { value } }).run();
      } else {
        tx.delete(serverIdentity).where(eq(serverIdentity.key, key)).run();
      }
    }
    return getBranding();
  });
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
  const png = rasterizeSvgLogo(req.file.buffer);
  const bytes = png ?? req.file.buffer;
  const mime = png ? 'image/png' : imageMime(bytes);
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
