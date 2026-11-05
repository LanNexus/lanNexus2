import type { GameSummary } from '@/modules/games/games.resource';

export interface EditPageData {
  id: string;
  name: string;
  iconUrl: string | null;
  error?: string;
  saved?: boolean;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escape a value for safe interpolation into HTML text nodes or attribute
 * values. Every dynamic value rendered by this module goes through here.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** Map a manifest status onto a fixed, allowlisted tag style. */
function statusClass(status: string): string {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'published') return 'status--published';
  if (normalized === 'draft') return 'status--draft';
  return 'status--other';
}

function editUrl(id: string): string {
  return `/games/${encodeURIComponent(id)}/edit`;
}

function updateUrl(id: string): string {
  return `/games/${encodeURIComponent(id)}`;
}

function footer(): string {
  return (
    '<footer class="foot">lanNexus2 repo service &middot; <a href="/games">JSON API</a> &middot; <a href="/health">Health</a></footer>'
  );
}

function renderGameRow(game: GameSummary): string {
  const href = editUrl(game.id);
  const icon = game.icon
    ? `<img class="thumb" src="${escapeHtml(game.icon)}" alt="" width="40" height="40" loading="lazy">`
    : '<span class="thumb--empty" aria-hidden="true"></span>';
  return `    <tr>
      <td data-label="Game">
        <div class="game-cell">${icon}<span class="game-name">${escapeHtml(game.name)}</span></div>
      </td>
      <td data-label="Type"><span class="type">${escapeHtml(game.type)}</span></td>
      <td data-label="Status"><span class="status ${statusClass(game.status)}">${escapeHtml(game.status)}</span></td>
      <td data-label="Actions" class="actions"><a class="link-btn" href="${escapeHtml(href)}">Edit</a></td>
    </tr>`;
}

function renderGameTable(games: GameSummary[]): string {
  const rows = games.map(renderGameRow).join('\n');
  return `<table class="games-table">
  <caption class="sr-only">Games in the repository</caption>
  <thead>
    <tr>
      <th scope="col">Game</th>
      <th scope="col">Type</th>
      <th scope="col">Status</th>
      <th scope="col"><span class="sr-only">Actions</span></th>
    </tr>
  </thead>
  <tbody>
${rows}
  </tbody>
</table>`;
}

function renderEmptyState(): string {
  return `<div class="empty">
  <p class="empty__title">No games indexed yet</p>
  <p class="empty__text">Games uploaded to the repository will appear here.</p>
</div>`;
}

function renderDocument(title: string, description: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<meta name="description" content="${escapeHtml(description)}">
<title>${escapeHtml(title)}</title>
<style>
${STYLES}
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

export function renderHomePage(games: GameSummary[]): string {
  const body = `<a class="skip-link" href="#main">Skip to content</a>
<main id="main" class="page">
  <header class="masthead">
    <p class="eyebrow">Admin</p>
    <h1>lanNexus2 Repo</h1>
    <p class="lede">Games indexed in this repository. Select a game to rename it or replace its icon.</p>
  </header>
  <div class="rule" role="presentation"></div>
  ${games.length === 0 ? renderEmptyState() : renderGameTable(games)}
  ${footer()}
</main>
`;
  return renderDocument(
    'lanNexus2 Repo',
    'Administer the lanNexus2 game repository on this network.',
    body,
  );
}

export function renderEditPage(data: EditPageData): string {
  const preview =
    data.iconUrl === null
      ? ''
      : `<div class="preview"><img src="${escapeHtml(data.iconUrl)}" alt="Current icon for ${escapeHtml(data.name)}" width="56" height="56"><span class="preview__label">Current icon</span></div>`;
  const error =
    data.error === undefined
      ? ''
      : `<div class="notice notice--error" role="alert">${escapeHtml(data.error)}</div>`;
  const saved =
    data.saved === true
      ? '<div class="notice notice--success" role="status">Changes saved.</div>'
      : '';
  const body = `<a class="skip-link" href="#main">Skip to content</a>
<main id="main" class="page">
  <header class="masthead">
    <p class="eyebrow">Edit game</p>
    <h1>${escapeHtml(data.name)}</h1>
  </header>
  <div class="rule" role="presentation"></div>
  <section class="panel">
    ${error}
    ${saved}
    ${preview}
    <form method="post" action="${escapeHtml(updateUrl(data.id))}" enctype="multipart/form-data">
      <div class="field">
        <label for="name">Name</label>
        <input type="text" id="name" name="name" required maxlength="255" autocomplete="off" value="${escapeHtml(data.name)}">
      </div>
      <div class="field">
        <label for="icon">Icon</label>
        <input type="file" id="icon" name="icon" accept="image/png,image/jpeg,image/webp,image/gif" aria-describedby="icon-help">
        <p class="help" id="icon-help">PNG, JPG, WebP or GIF up to 5 MB. Leave empty to keep the current icon.</p>
      </div>
      <div class="form-actions">
        <button class="btn" type="submit">Save changes</button>
      </div>
    </form>
  </section>
  <p class="back"><a href="/">Back to all games</a></p>
  ${footer()}
</main>
`;
  return renderDocument(
    `Edit ${data.name} · lanNexus2 Repo`,
    `Rename ${data.name} or replace its icon in the lanNexus2 repository.`,
    body,
  );
}

export function renderNotFoundPage(message: string): string {
  const body = `<a class="skip-link" href="#main">Skip to content</a>
<main id="main" class="page">
  <header class="masthead">
    <p class="eyebrow">Error</p>
    <h1>Not found</h1>
  </header>
  <div class="rule" role="presentation"></div>
  <div class="panel">
    <p class="message">${escapeHtml(message)}</p>
  </div>
  <p class="back"><a href="/">Back to all games</a></p>
  ${footer()}
</main>
`;
  return renderDocument(
    'Not found · lanNexus2 Repo',
    'The requested page could not be found.',
    body,
  );
}

const STYLES = `:root {
  color-scheme: light dark;
  --bg: #f3f3ef;
  --surface: #ffffff;
  --surface-alt: #fafafa;
  --hover: #fafaf6;
  --ink: #1d1d1a;
  --muted: #67675f;
  --line: #ddddd5;
  --accent: #0f6a5a;
  --accent-strong: #0a4f43;
  --accent-contrast: #ffffff;
  --accent-tint: #eaf3ef;
  --accent-line: #bad7cd;
  --danger: #a4271b;
  --danger-tint: #fcecea;
  --danger-line: #edc4bf;
  --warn: #775000;
  --warn-tint: #fdf4dc;
  --warn-line: #ecd69b;
  --neutral-tint: #f4f4ef;
  --neutral-line: #e4e4dc;
  --radius: 8px;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1a1a17;
    --surface: #22221e;
    --surface-alt: #282823;
    --hover: #262622;
    --ink: #eceade;
    --muted: #a8a89b;
    --line: #3b3b34;
    --accent: #63c9b1;
    --accent-strong: #8fdcc8;
    --accent-contrast: #0b2b24;
    --accent-tint: #1d3b34;
    --accent-line: #2f5a4f;
    --danger: #f0a595;
    --danger-tint: #3b1f1a;
    --danger-line: #5e332c;
    --warn: #e8c56e;
    --warn-tint: #3a2f16;
    --warn-line: #5c4a22;
    --neutral-tint: #2d2d28;
    --neutral-line: #404039;
  }
}

* { box-sizing: border-box; }

html {
  background: var(--bg);
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--sans);
  font-size: 16px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.page {
  max-width: 60rem;
  margin: 0 auto;
  padding: 56px 24px 72px;
}

.skip-link {
  position: absolute;
  top: -3rem;
  left: 16px;
  z-index: 10;
  padding: 8px 14px;
  border-radius: 0 0 6px 6px;
  background: var(--accent);
  color: var(--accent-contrast);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  transition: top 0.15s ease;
}

.skip-link:focus { top: 0; }

:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 3px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* Masthead */

.eyebrow {
  margin: 0;
  font-family: var(--mono);
  font-size: 12px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--accent-strong);
}

h1 {
  margin: 6px 0 0;
  font-size: clamp(26px, 4vw, 34px);
  line-height: 1.15;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
}

.lede {
  margin: 14px 0 0;
  max-width: 62ch;
  color: var(--muted);
}

.rule {
  height: 1px;
  margin: 26px 0 22px;
  background: var(--line);
}

/* Game table */

.games-table {
  width: 100%;
  border-collapse: collapse;
}

.games-table th {
  padding: 0 6px 8px;
  border-bottom: 1px solid var(--line);
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.06em;
  text-align: left;
  text-transform: uppercase;
  color: var(--muted);
  white-space: nowrap;
}

.games-table td {
  padding: 12px 6px;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
}

.games-table tbody tr:last-child td { border-bottom: 0; }
.games-table tbody tr:hover { background: var(--hover); }

.game-cell {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.thumb,
.thumb--empty {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 6px;
}

.thumb {
  object-fit: cover;
  border: 1px solid var(--line);
  background: var(--surface-alt);
}

.thumb--empty {
  display: inline-block;
  border: 1px dashed var(--line);
  background: var(--surface-alt);
}

.game-name {
  font-size: 14.5px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.type {
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
  white-space: nowrap;
}

.status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 7px;
  border: 1px solid;
  border-radius: 4px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 400;
  letter-spacing: 0.06em;
  line-height: 19px;
  text-transform: uppercase;
  white-space: nowrap;
}

.status::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.status--published {
  color: var(--accent-strong);
  background: var(--accent-tint);
  border-color: var(--accent-line);
}

.status--draft {
  color: var(--warn);
  background: var(--warn-tint);
  border-color: var(--warn-line);
}

.status--other {
  color: var(--muted);
  background: var(--neutral-tint);
  border-color: var(--neutral-line);
}

.actions {
  text-align: right;
  white-space: nowrap;
}

.link-btn {
  display: inline-block;
  padding: 5px 10px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface);
  color: var(--accent-strong);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
}

.link-btn:hover {
  background: var(--accent-tint);
  border-color: var(--accent-line);
  color: var(--accent-strong);
}

/* Empty state */

.empty { padding: 22px 6px; }

.empty__title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
}

.empty__text {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 14px;
}

/* Panel and forms */

.panel {
  max-width: 40rem;
  padding: 22px 24px 24px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
}

.message { margin: 0; }

.notice {
  margin: 0 0 16px;
  padding: 12px 14px;
  border: 1px solid;
  border-radius: 6px;
  font-size: 14px;
}

.notice--error {
  color: var(--danger);
  background: var(--danger-tint);
  border-color: var(--danger-line);
}

.notice--success {
  color: var(--accent-strong);
  background: var(--accent-tint);
  border-color: var(--accent-line);
}

.preview {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 0 0 18px;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-alt);
}

.preview img {
  width: 56px;
  height: 56px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  object-fit: cover;
}

.preview__label {
  color: var(--muted);
  font-size: 13px;
}

.field { margin-top: 16px; }

.field > label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.field input[type="text"],
.field input[type="file"] {
  display: block;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface-alt);
  color: var(--ink);
  font: inherit;
  font-size: 14px;
}

.field input[type="text"]:focus,
.field input[type="file"]:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-tint);
  background: var(--surface);
}

.field input[type="file"] { padding: 8px; }

.field input[type="file"]::file-selector-button {
  margin-right: 10px;
  padding: 7px 12px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface);
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.field input[type="file"]::file-selector-button:hover {
  background: var(--neutral-tint);
}

.help {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.form-actions { margin-top: 18px; }

.btn {
  display: inline-block;
  padding: 9px 18px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--accent);
  color: var(--accent-contrast);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.btn:hover {
  background: var(--accent-strong);
  border-color: var(--accent-strong);
  color: var(--accent-contrast);
}

.back {
  margin: 18px 0 0;
  font-size: 14px;
}

/* Footer */

.foot {
  margin-top: 26px;
  color: var(--muted);
  font-size: 12.5px;
}

.foot a { color: var(--accent-strong); }

/* Responsive */

@media (max-width: 540px) {
  .page { padding: 32px 16px 56px; }
  .panel { padding: 18px 16px 20px; }

  .games-table thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
  }

  .games-table,
  .games-table tbody,
  .games-table tr,
  .games-table td {
    display: block;
    width: 100%;
  }

  .games-table tr {
    padding: 12px 0;
    border-bottom: 1px solid var(--line);
  }

  .games-table tbody tr:last-child { border-bottom: 0; }

  .games-table td {
    padding: 2px 0;
    border-bottom: 0;
  }

  .games-table td::before {
    content: attr(data-label);
    display: block;
    margin-bottom: 2px;
    font-family: var(--mono);
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .games-table td[data-label="Actions"] { padding-top: 8px; }

  .actions { text-align: left; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    transition: none !important;
    scroll-behavior: auto !important;
  }
}
`;
