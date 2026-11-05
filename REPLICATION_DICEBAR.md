# REPLICATION.md

This document provides a complete technical specification for re-implementing the dicebear-api project in another codebase.

> **Note**: This is a historical reference for the original `dicebear-api` implementation that was replicated. The `lannexus.local` URLs below point at the original author's mDNS-advertised host, which is no longer used; substitute a reachable URL such as `http://localhost:5173/icon.png`.

## 1. Project Overview

The dicebear-api is a minimal Express.js HTTP server that generates avatar images on-the-fly using the DiceBear library. It accepts avatar configuration as a base64url-encoded JSON query parameter (`q`), renders avatars in SVG/PNG/JPG formats, and returns the rendered image as the HTTP response.

It also includes a custom "shirt graphic" overlay system that replaces the t-shirt area of avataaars-style avatars with preset logo graphics (e.g., a branded logo fetched from a remote URL).

## 2. Tech Stack

| Technology | Version | Purpose |
|------------|---------|---------|
| Node.js | ≥ 18 (for native `fetch`) | Runtime |
| ESM (`"type": "module"`) | — | Module system |
| Express | ^4.19.0 | HTTP server framework |
| @dicebear/core | ^9.0.0 | Avatar generation core |
| @dicebear/avataaars | ^9.3.1 | Avataaars avatar sprite set |
| @resvg/resvg-js | ^2.6.0 | SVG-to-PNG rasterization |

No build step, no transpiler, no bundler. Plain JavaScript executed directly by Node.js.

## 3. Project Structure

```
dicebear-api/
├── server.mjs                    # Express server: routes, error handling, shutdown
├── shirt-graphic.mjs             # Shirt graphic resolution & SVG post-processing
├── shirt-graphic-presets.mjs     # Preset registry & dispatcher
├── lannexus-shirt-graphic.mjs    # Lannexus logo fetcher (remote PNG → base64 SVG)
├── package.json                  # Dependencies & metadata
```

### File Roles

- **`server.mjs`** — Main entry point. Defines all Express routes, the style map, option normalization, the base64url decoder, graceful shutdown, and the dead proxy function.
- **`shirt-graphic.mjs`** — Resolves which shirt graphic preset is requested, strips custom keys from DiceBear options, and post-processes generated SVG to inject the graphic via regex.
- **`shirt-graphic-presets.mjs`** — Registry (`SHIRT_GRAPHIC_PRESETS` object) and async dispatcher (`getShirtGraphicPresetSvg`) that maps preset names to SVG markup.
- **`lannexus-shirt-graphic.mjs`** — Fetches a PNG icon from a logo URL (`http://lannexus.local/icon.png` in the original environment; use `http://localhost:5173/icon.png` or another reachable host), converts it to a base64-encoded SVG `<image>` element, caches it in memory, and falls back to a text "LN" logo on failure.

## 4. API Endpoints

### 4.1 Healthcheck

```
GET /
```

Returns plain-text usage instructions.

**Response:** `200 text/plain`

---

### 4.2 SVG Avatar

```
GET /:style.svg?q=<base64url-encoded-json>
```

Generates an SVG avatar.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `:style` | path | Yes | Avatar style name. Currently only `avataaars` is supported. |
| `q` | query | Yes | base64url-encoded JSON object with DiceBear options. |

**Success:** `200 image/svg+xml` — raw SVG string

---

### 4.3 PNG Avatar

```
GET /:style.png?q=<base64url-encoded-json>
```

Rasterizes the SVG avatar to PNG using `@resvg/resvg-js`.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `:style` | path | Yes | Avatar style name. |
| `q` | query | Yes | base64url-encoded JSON. |

**Success:** `200 image/png` — PNG binary

---

### 4.4 JPG Avatar

```
GET /:style.jpg?q=<base64url-encoded-json>
```

⚠️ **This endpoint returns PNG binary data with an `image/jpeg` Content-Type header.** It does NOT produce a true JPEG. This is a known caveat (see Section 14).

**Success:** `200 image/jpeg` — PNG binary (not actual JPEG)

## 5. Request Format: The `q` Parameter

All avatar options are passed as a single query parameter named `q`, which contains a base64url-encoded JSON object.

### Encoding Process (Client-Side)

```javascript
const options = {
  seed: "John",
  backgroundColor: ["b6e3f4"],
  skinColor: ["ae5d29"],
  clothing: ["hoodie"],
  clothesColor: ["262e33"],
};

const jsonStr = JSON.stringify(options);
const b64 = btoa(jsonStr)
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");

const url = `/avataaars.svg?q=${b64}`;
```

### Decoding Process (Server-Side)

```javascript
function parseQParameter(rawQ) {
  if (typeof rawQ !== "string" || rawQ.trim() === "") {
    throw new Error("Missing q parameter");
  }
  // 1. base64url → base64
  let b64 = rawQ.replace(/-/g, "+").replace(/_/g, "/");
  // 2. Restore padding
  const padding = 4 - (b64.length % 4);
  if (padding !== 4) b64 = b64 + "=".repeat(padding);
  // 3. Decode
  const jsonString = Buffer.from(b64, "base64").toString("utf8");
  // 4. Parse
  return JSON.parse(jsonString);
}
```

## 6. DiceBear avataaars Options Schema

The `q` JSON object is passed directly to DiceBear's `createAvatar(avataaars, options)`. Below is the full schema of supported options for the avataaars style.

### Core Options

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `seed` | `string` | random | Seed for deterministic generation. Kept scalar. |
| `size` | `number` | 256 | Output size in pixels. Kept scalar. |
| `radius` | `number` | 0 | Border radius. Kept scalar. |
| `scale` | `number` | 100 | Scale percentage. Kept scalar. |
| `flip` | `boolean` | false | Flip horizontally. Kept scalar. |
| `rotate` | `number` | 0 | Rotation in degrees. Kept scalar. |
| `translateX` | `number` | 0 | Horizontal translation. Kept scalar. |
| `translateY` | `number` | 0 | Vertical translation. Kept scalar. |
| `backgroundColor` | `string[]` | — | Hex color(s) without `#`. Auto-wrapped to array. |
| `backgroundType` | `string[]` | `["solid"]` | `"solid"` or `"gradient"`. Auto-wrapped to array. |

### Face Options

| Key | Type | Description |
|-----|------|-------------|
| `skinColor` | `string[]` | Skin color(s) (e.g. `"ae5d29"`). Auto-wrapped to array. |
| `eyebrows` | `string[]` | Eyebrow style(s). Auto-wrapped to array. |
| `eyes` | `string[]` | Eye style(s). Auto-wrapped to array. |
| `mouth` | `string[]` | Mouth style(s). Auto-wrapped to array. |
| `nose` | `string[]` | Nose style(s). Auto-wrapped to array. |

### Hair / Top Options

| Key | Type | Description |
|-----|------|-------------|
| `top` | `string[]` | Hair/hat style(s). Auto-wrapped to array. |
| `topProbability` | `number` | Probability of hair appearing (0–100). Kept scalar. |
| `hairColor` | `string[]` | Hair color(s). Auto-wrapped to array. |

### Clothing Options

| Key | Type | Description |
|-----|------|-------------|
| `clothing` | `string[]` | Clothing type(s): `"blazerAndShirt"`, `"blazerAndSweater"`, `"collarAndSweater"`, `"graphicShirt"`, `"hoodie"`, `"overall"`, `"shirtCrewNeck"`, `"shirtScoopNeck"`, `"shirtVNeck"`. Auto-wrapped to array. |
| `clothingGraphic` | `string[]` | Graphic type(s): `"bat"`, `"bear"`, `"cumbia"`, `"diamond"`, `"holiday"`, `"pizza"`, `"resist"`, `"skull"`, `"skullOutline"`. Also accepts custom presets like `"lannexus"`. Auto-wrapped to array. |
| `clothesColor` | `string[]` | Clothing color(s). Auto-wrapped to array. |

### Accessories Options

| Key | Type | Description |
|-----|------|-------------|
| `accessories` | `string[]` | Accessory type(s). Auto-wrapped to array. |
| `accessoriesColor` | `string[]` | Accessory color(s). Auto-wrapped to array. |
| `accessoriesProbability` | `number` | Probability of accessories (0–100). Kept scalar. |

### Facial Hair Options

| Key | Type | Description |
|-----|------|-------------|
| `facialHair` | `string[]` | Facial hair type(s). Auto-wrapped to array. |
| `facialHairColor` | `string[]` | Facial hair color(s). Auto-wrapped to array. |
| `facialHairProbability` | `number` | Probability of facial hair (0–100). Kept scalar. |

### Custom Options (Non-Standard DiceBear)

| Key | Type | Description |
|-----|------|-------------|
| `shirtGraphic` | `string` | Custom shirt graphic preset name (e.g., `"lannexus"`). Kept scalar. Stripped before passing to DiceBear. |

### Style Options

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `style` | `string[]` | `["circle"]` | `"circle"` or `"transparent"`. Auto-wrapped to array. |

### Meta Options

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `clip` | `boolean` | `false` | Clip to circle. Kept scalar. |
| `randomizeIds` | `boolean` | `false` | Randomize SVG element IDs. Kept scalar. |

## 7. Image Output Formats

| Route | Content-Type | Actual Format | Library |
|-------|--------------|---------------|---------|
| `/:style.svg` | `image/svg+xml` | SVG string | `@dicebear/core` |
| `/:style.png` | `image/png` | PNG binary | `@resvg/resvg-js` |
| `/:style.jpg` | `image/jpeg` | **PNG binary** ⚠️ | `@resvg/resvg-js` + wrong MIME |

### Rasterization Code

```javascript
import { Resvg } from "@resvg/resvg-js";

const resvg = new Resvg(svg, {
  fitTo: { mode: "width", value: options.size || 256 },
});
const pngData = resvg.render();
const pngBuffer = pngData.asPng();
```

The PNG buffer is sent directly. For the JPG route, the same buffer is sent with `image/jpeg` content type.

## 8. Shirt Graphic System

The shirt graphic system is a custom extension that overlays a logo graphic onto the t-shirt area of avataaars avatars. It works as a 4-stage pipeline:

### 8.1 Preset Registry (`shirt-graphic-presets.mjs`)

A simple object maps preset names to truthy values:

```javascript
export const SHIRT_GRAPHIC_PRESETS = {
  lannexus: true,
};
```

The dispatcher function routes to the appropriate markup generator:

```javascript
export async function getShirtGraphicPresetSvg(presetName) {
  if (presetName === "lannexus") return getLannexusLogoMarkup();
  return "";
}
```

### 8.2 Logo Fetcher (`lannexus-shirt-graphic.mjs`)

1. Fetches the logo from the configured URL (`http://lannexus.local/icon.png` in the original environment; substitute a reachable URL such as `http://localhost:5173/icon.png`) via `fetch()`.
2. Reads the response as a buffer.
3. Base64-encodes it and wraps in an SVG `<image>` element:

   ```xml
   <image x="30" y="3" width="46" height="46" preserveAspectRatio="xMidYMid meet" href="data:image/png;base64,...." />
   ```

4. Caches the result in module-level variables (in-memory, no TTL).
5. On fetch failure, returns a text fallback:

   ```xml
   <g><text x="50" y="34" text-anchor="middle" fill="#ffffff" font-size="14" font-family="sans-serif" font-weight="700">LN</text></g>
   ```

### 8.3 Option Resolution (`shirt-graphic.mjs`)

The system supports two ways to trigger a shirt graphic:

1. **`shirtGraphic: "lannexus"`** — custom key, checked second, throws on unknown presets.
2. **`clothingGraphic: ["lannexus"]`** — standard DiceBear key, checked first, silently ignored if not a known preset.

Resolution priority: `clothingGraphic` → `shirtGraphic`.

### 8.4 SVG Post-Processing

After DiceBear generates the SVG, the shirt graphic is injected via regex replacement:

```javascript
svg.replace(
  /<g transform="translate\(77 58\)">[\s\S]*?<\/g>/,
  `<g transform="translate(77 58)">${presetSvg}</g>`
);
```

This replaces the contents of the SVG group at `translate(77, 58)` — which is the t-shirt graphic region in avataaars — with the preset logo markup.

The system also forces `clothing: ["graphicShirt"]` in the DiceBear options when a shirt graphic is active, which tells DiceBear to render a blank graphic-ready shirt instead of a styled one.

## 9. Option Normalization Logic

Before options are passed to DiceBear, a normalization step converts most values to arrays. DiceBear expects certain keys to be arrays of possible values.

```javascript
const scalarKeys = new Set([
  "seed", "size", "radius", "scale",
  "translateX", "translateY", "rotate", "flip",
  "shirtGraphic",
]);
```

**Rules:**

- Keys in `scalarKeys` are preserved as-is (not wrapped).
- Nested objects (e.g., `mouth: { ... }`) are preserved as-is.
- `null`/`undefined` values are removed.
- All other values (strings, numbers, booleans) are wrapped in a single-element array.
- Arrays are passed through unchanged.

## 10. Error Handling

All errors return JSON with the following structure:

```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable description",
    "...extra": "context fields"
  }
}
```

| HTTP | Code | Condition |
|------|------|-----------|
| 400 | `INVALID_Q_JSON` | Missing `q` param, invalid base64, or malformed JSON. |
| 400 | `INVALID_SHIRT_GRAPHIC` | `shirtGraphic` value not found in `SHIRT_GRAPHIC_PRESETS`. |
| 404 | `UNKNOWN_STYLE` | `:style` path param not in the `styles` map. |
| 500 | `AVATAR_GENERATION_FAILED` | DiceBear threw during SVG generation or resvg threw during rasterization. |
| 503 | `PROXY_UNAVAILABLE` | **Dead code** — `MAIN_SERVER_URL` not set. |
| 502 | `PROXY_ERROR` / `PROXY_FETCH_FAILED` | **Dead code** — upstream proxy failures. |

## 11. Environment Variables

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `PORT` | No | `3000` | HTTP port the server listens on. |
| `MAIN_SERVER_URL` | No | — | Used only by dead proxy code (see Section 14). |

## 12. Graceful Shutdown

The server handles `SIGTERM` and `SIGINT`:

1. Calls `httpServer.close()` to stop accepting new connections.
2. Sets a 5-second timeout for forced exit.
3. Exits with code `0` on graceful close, `1` on timeout.

```javascript
function shutdown(signal) {
  console.log(`\n${signal} received, shutting down gracefully...`);
  httpServer.close(() => {
    console.log('HTTP server closed');
    process.exit(0);
  });
  setTimeout(() => {
    console.error('Forced shutdown after timeout');
    process.exit(1);
  }, 5000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
```

## 13. Style Map

The `styles` object in `server.mjs` maps URL path parameters to DiceBear sprite modules:

```javascript
import { createAvatar } from "@dicebear/core";
import * as avataaars from "@dicebear/avataaars";

const styles = {
  avataaars,
};
```

To add a new style, install the corresponding `@dicebear/<style>` package, import it, and add it to this map. No other code changes are required — the route handlers already iterate over `styles` dynamically.

The DiceBear v9 integration pattern is:

```javascript
import { createAvatar } from "@dicebear/core";
import * as styleModule from "@dicebear/avataaars";

const svg = createAvatar(styleModule, options).toString();
```

Note that DiceBear v9 exports the module as a namespace (`import * as ...`), not as individual named exports.

## 14. Notable Caveats & Dead Code

### 14.1 JPG Returns PNG Data

The `/:style.jpg` endpoint rasterizes to PNG via resvg, then sets `Content-Type: image/jpeg`. The binary body is PNG data, not a true JPEG. Browsers generally render this correctly due to content sniffing, but any application that strictly validates JPEG headers will fail. The code contains a commented-out `sharp`-based implementation that was never enabled.

### 14.2 Dead Proxy Code

`proxyMainServerRequest()` in `server.mjs` is never called by any route. It forwards requests to `MAIN_SERVER_URL`. The error codes `PROXY_UNAVAILABLE`, `PROXY_ERROR`, and `PROXY_FETCH_FAILED` are defined but unreachable.

### 14.3 Hardcoded URL

`lannexus-shirt-graphic.mjs` contains a hardcoded URL `http://lannexus.local/icon.png`. That hostname was advertised over mDNS in the original environment and no longer resolves; point the logo URL at a reachable host such as `http://localhost:5173/icon.png`.

### 14.4 No Authentication or Rate Limiting

There is no authentication middleware, no API keys, no rate limiting, and no request size limits. The server is intended for internal/local use only.

### 14.5 No Input Validation Beyond JSON Parsing

The JSON from `q` is decoded and passed to DiceBear without validation of individual field values. Invalid color strings or unknown enum values are handled by DiceBear's internal defaults.

### 14.6 No Tests

There are no unit tests, integration tests, or end-to-end tests.

### 14.7 Regex-Based SVG Injection

The shirt graphic injection uses a regex pattern `<g transform="translate\(77 58\)">` that is specific to the avataaars sprite's internal SVG structure. If DiceBear changes the transform coordinates in a future version, the injection will silently fail (the shirt graphic will not appear).

## 15. Package.json Reference

```json
{
  "name": "dicebear-lite-api",
  "version": "1.0.0",
  "description": "Minimal DiceBear-like API that accepts JSON in q= and returns only SVG at paths like /avataaars.svg",
  "type": "module",
  "main": "server.mjs",
  "scripts": {
    "start": "NODE_ENV=production node server.mjs",
    "dev": "NODE_ENV=development node server.mjs"
  },
  "keywords": ["dicebear", "avatar", "svg", "api"],
  "license": "MIT",
  "dependencies": {
    "@dicebear/avataaars": "^9.3.1",
    "@dicebear/core": "^9.0.0",
    "@resvg/resvg-js": "^2.6.0",
    "express": "^4.19.0"
  }
}
```

## 16. Quick Start

```bash
npm install
npm start
# Server listening on http://localhost:3000
```

Then generate an avatar:

```bash
# Encode: {"seed":"John","backgroundColor":["b6e3f4"]}
# base64url: eyJzZWVkIjoiSm9obiIsImJhY2tncm91bmRDb2xvciI6WyJiNmUzZjQiXX0

curl "http://localhost:3000/avataaars.svg?q=eyJzZWVkIjoiSm9obiIsImJhY2tncm91bmRDb2xvciI6WyJiNmUzZjQiXX0" > avatar.svg
curl "http://localhost:3000/avataaars.png?q=eyJzZWVkIjoiSm9obiIsImJhY2tncm91bmRDb2xvciI6WyJiNmUzZjQiXX0" > avatar.png
```

## 17. Adding a New Shirt Graphic Preset

1. Add the preset key to `SHIRT_GRAPHIC_PRESETS` in `shirt-graphic-presets.mjs`:

   ```javascript
   export const SHIRT_GRAPHIC_PRESETS = {
     lannexus: true,
     mybrand: true,
   };
   ```

2. Add a case in `getShirtGraphicPresetSvg()`:

   ```javascript
   if (presetName === "mybrand") return getMyBrandLogoMarkup();
   ```

3. Create a new module (or inline function) that returns an SVG fragment string suitable for injection into the `translate(77 58)` group.

4. No changes to `server.mjs` — the existing route handlers automatically pick up new presets.
