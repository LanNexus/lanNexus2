import { Resvg } from '@resvg/resvg-js';
import { BadRequestError } from '@/shared/errors';

export function rasterizeSvgLogo(bytes: Buffer): Buffer | null {
  if (!/<svg(?:\s|>)/i.test(bytes.toString('utf8'))) return null;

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
    return renderer.render().asPng();
  } catch {
    throw new BadRequestError('Unable to render SVG logo. Upload a simpler SVG or a PNG image.');
  }
}
