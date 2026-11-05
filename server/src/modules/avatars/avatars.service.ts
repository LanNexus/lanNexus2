import { createAvatar } from '@dicebear/core';
import * as avataaars from '@dicebear/avataaars';
import { Resvg } from '@resvg/resvg-js';
import { NotFoundError, InternalError } from '../../shared/errors';
import {
  parseQParameter,
  normalizeOptions,
  stripCustomKeys,
} from './avatars.options';
import {
  resolveShirtGraphic,
  getShirtGraphicPresetSvg,
  injectShirtGraphic,
} from './shirt-graphic';

/** Maps URL path style names to DiceBear sprite modules. */
const STYLES: Record<string, typeof avataaars> = {
  avataaars,
};

/** Supported output formats. */
type OutputFormat = 'svg' | 'png' | 'jpg';

export interface AvatarOptions {
  format: OutputFormat;
  style: string;
  rawQ: unknown;
}

export interface AvatarResult {
  contentType: string;
  body: string | Buffer;
}

/**
 * Check if a style name is valid.
 */
export function isValidStyle(style: string): boolean {
  return style in STYLES;
}

/**
 * Generate an avatar image.
 *
 * Pipeline:
 *   1. Decode & normalize the `q` parameter
 *   2. Resolve any shirt graphic preset
 *   3. Force clothing to graphicShirt when a shirt graphic is active
 *   4. Generate SVG via DiceBear
 *   5. Inject shirt graphic into the SVG
 *   6. Rasterize to PNG if needed (jpg route also returns PNG binary)
 */
export async function generateAvatar(opts: AvatarOptions): Promise<AvatarResult> {
  const { format, style, rawQ } = opts;

  if (!isValidStyle(style)) {
    throw new NotFoundError(`Unknown avatar style: "${style}"`);
  }

  // 1. Decode & normalize
  const parsed = parseQParameter(rawQ);
  let options = normalizeOptions(parsed);

  // 2. Resolve shirt graphic
  const preset = resolveShirtGraphic(options);
  const presetSvg = preset ? await getShirtGraphicPresetSvg(preset) : '';

  // 3. Force graphicShirt when shirt graphic is active
  if (preset) {
    options = { ...options, clothing: ['graphicShirt'] };
  }

  // Strip custom keys before passing to DiceBear
  const dicebearOptions = stripCustomKeys(options);

  // 4. Generate SVG
  const styleModule = STYLES[style]!;
  let svg: string;
  try {
    svg = createAvatar(styleModule, dicebearOptions).toString();
  } catch (err) {
    console.error('DiceBear avatar generation failed:', err);
    throw new InternalError('Avatar generation failed');
  }

  // 5. Inject shirt graphic
  if (presetSvg) {
    svg = injectShirtGraphic(svg, presetSvg);
  }

  // 6. Return based on format
  if (format === 'svg') {
    return { contentType: 'image/svg+xml', body: svg };
  }

  // PNG (and JPG — which returns PNG binary with image/jpeg MIME, matching original spec)
  try {
    const size = Number(options.size) || 256;
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: size },
    });
    const pngData = resvg.render();
    const pngBuffer = pngData.asPng();

    if (format === 'jpg') {
      // Known caveat: returns PNG binary with image/jpeg content-type
      return { contentType: 'image/jpeg', body: pngBuffer };
    }

    return { contentType: 'image/png', body: pngBuffer };
  } catch (err) {
    console.error('Resvg rasterization failed:', err);
    throw new InternalError('Avatar rasterization failed');
  }
}
