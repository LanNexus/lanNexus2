import { BadRequestError } from '../../shared/errors';
import { env } from '../../config';

/**
 * Shirt graphic preset registry.
 * Add new presets here as needed.
 */
export const SHIRT_GRAPHIC_PRESETS: Record<string, true> = {
  lannexus: true,
};

/** Cache for the fetched logo markup (no TTL — matches original spec). */
let cachedLogoMarkup: string | null = null;

/**
 * Fetch the Lannexus logo PNG, convert to base64 SVG <image> element.
 * Falls back to a text "LN" logo on failure.
 */
async function createLannexusLogoMarkup(): Promise<string> {
  const logoUrl = env.DICEBEAR_LOGO_URL;

  if (!logoUrl) {
    return createFallbackTextLogo();
  }

  try {
    const response = await fetch(logoUrl);
    if (!response.ok) {
      console.warn(`Shirt graphic fetch failed (${response.status}), using fallback`);
      return createFallbackTextLogo();
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    const base64 = buffer.toString('base64');

    // Validate content type against a whitelist to prevent SVG injection via malicious headers.
    // The spec expects a PNG, so we restrict to safe image types.
    const rawContentType = response.headers.get('content-type') ?? 'image/png';
    const allowedTypes = /^image\/(png|jpeg|gif|webp|svg\+xml)$/;
    const contentType = allowedTypes.test(rawContentType) ? rawContentType : 'image/png';

    return `<image x="30" y="3" width="46" height="46" preserveAspectRatio="xMidYMid meet" href="data:${contentType};base64,${base64}" />`;
  } catch (err) {
    console.warn('Shirt graphic fetch error, using fallback:', err);
    return createFallbackTextLogo();
  }
}

/** Text fallback when the logo can't be fetched. */
function createFallbackTextLogo(): string {
  return `<g><text x="50" y="34" text-anchor="middle" fill="#ffffff" font-size="14" font-family="sans-serif" font-weight="700">LN</text></g>`;
}

/** Resolve the preset SVG markup for a given preset name (with caching). */
export async function getShirtGraphicPresetSvg(presetName: string): Promise<string> {
  if (presetName === 'lannexus') {
    if (!cachedLogoMarkup) {
      cachedLogoMarkup = await createLannexusLogoMarkup();
    }
    return cachedLogoMarkup;
  }
  return '';
}

/**
 * Determine which shirt graphic preset to use from the options.
 *
 * Priority:
 *   1. `clothingGraphic` array — standard DiceBear key (silently ignored if unknown)
 *   2. `shirtGraphic` string — custom key (throws on unknown presets)
 *
 * Returns null if no shirt graphic is requested.
 */
export function resolveShirtGraphic(options: Record<string, unknown>): string | null {
  // Check clothingGraphic array first (standard key)
  const clothingGraphic = options.clothingGraphic;
  if (Array.isArray(clothingGraphic)) {
    for (const g of clothingGraphic) {
      if (typeof g === 'string' && SHIRT_GRAPHIC_PRESETS[g]) {
        return g;
      }
    }
  }

  // Check shirtGraphic string (custom key, stricter)
  const shirtGraphic = options.shirtGraphic;
  if (typeof shirtGraphic === 'string') {
    if (!SHIRT_GRAPHIC_PRESETS[shirtGraphic]) {
      throw new BadRequestError(`Unknown shirt graphic preset: "${shirtGraphic}"`);
    }
    return shirtGraphic;
  }

  return null;
}

/**
 * Inject the shirt graphic SVG into the avatar SVG via regex replacement.
 * Replaces the contents of the `<g transform="translate(77 58)">` group.
 *
 * Also forces `clothing: ["graphicShirt"]` when a shirt graphic is active.
 */
export function injectShirtGraphic(svg: string, presetSvg: string): string {
  if (!presetSvg) return svg;

  const result = svg.replace(
    /<g transform="translate\(77 58\)">[\s\S]*?<\/g>/,
    `<g transform="translate(77 58)">${presetSvg}</g>`,
  );

  if (result === svg) {
    console.warn('Shirt graphic injection: transform group not found in SVG — graphic not applied');
  }

  return result;
}
