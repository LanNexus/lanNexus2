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

/** Escape a value for safe interpolation into HTML text or attributes. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

function editUrl(id: string): string {
  return `/games/${encodeURIComponent(id)}/edit`;
}

function updateUrl(id: string): string {
  return `/games/${encodeURIComponent(id)}`;
}

function statusClass(status: string): string {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'published') return 'status--published';
  if (normalized === 'draft') return 'status--draft';
  return 'status--other';
}

function renderDocument(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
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

function renderGameRow(game: GameSummary): string {
  const href = editUrl(game.id);
  const icon = game.icon
    ? `<img class="thumb" src="${escapeHtml(game.icon)}" alt="" width="40" height="40" loading="lazy">`
    : '<span class="thumb--empty" aria-hidden="true"></span>';
  return `    <tr>
      <td data-label="Game"><div class="game-cell">${icon}<span class="game-name">${escapeHtml(game.name)}</span></div></td>
      <td data-label="Type"><span class="type">${escapeHtml(game.type)}</span></td>
      <td data-label="Status"><span class="status ${statusClass(game.status)}">${escapeHtml(game.status)}</span></td>
      <td data-label="Actions" class="actions"><a class="link-btn" href="${escapeHtml(href)}">Edit</a></td>
    </tr>`;
}

export function renderHomePage(games: GameSummary[]): string {
  const body = `<a class="skip-link" href="#main">Skip to content</a>
<main id="main" class="wrap">
  <header class="page-head">
    <span class="mark" aria-hidden="true">LN</span>
    <div class="page-head__text">
      <h1>lanNexus2 Repo</h1>
      <p class="lede">Games indexed in this repository. Select a game to rename it or replace its icon.</p>
    </div>
  </header>
  ${
    games.length === 0
      ? '<div class="empty"><p class="empty__title">No games indexed yet</p><p class="empty__text">Games uploaded to the repository will appear here.</p></div>'
      : `<div class="table-wrap"><table class="games-table">
  <caption class="sr-only">Games in the repository</caption>
  <thead><tr><th scope="col">Game</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
  <tbody>
${games.map(renderGameRow).join('\n')}
  </tbody>
</table></div>`
  }
  <footer class="foot"><p>lanNexus2 repo service</p></footer>
</main>
`;
  return renderDocument('lanNexus2 Repo', body);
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
<main id="main" class="wrap">
  <header class="page-head">
    <span class="mark" aria-hidden="true">LN</span>
    <div class="page-head__text">
      <p class="eyebrow">Edit game</p>
      <h1>${escapeHtml(data.name)}</h1>
    </div>
  </header>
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
        <input type="file" id="icon" name="icon" accept="image/png,image/jpeg,image/webp,image/gif">
        <p class="help">PNG, JPG, WebP or GIF up to 5 MB. Leave empty to keep the current icon.</p>
      </div>
      <button class="btn" type="submit">Save changes</button>
    </form>
  </section>
  <p class="back"><a href="/">Back to all games</a></p>
  <footer class="foot"><p>lanNexus2 repo service</p></footer>
</main>
`;
  return renderDocument(`Edit ${data.name}`, body);
}

export function renderNotFoundPage(message: string): string {
  const body = `<a class="skip-link" href="#main">Skip to content</a>
<main id="main" class="wrap">
  <header class="page-head">
    <span class="mark" aria-hidden="true">LN</span>
    <div class="page-head__text">
      <p class="eyebrow">Error</p>
      <h1>Not found</h1>
    </div>
  </header>
  <div class="panel"><p class="message">${escapeHtml(message)}</p></div>
  <p class="back"><a href="/">Back to all games</a></p>
  <footer class="foot"><p>lanNexus2 repo service</p></footer>
</main>
`;
  return renderDocument('Not found', body);
}

const STYLES = `*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 16px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
:root {
  color-scheme: light dark;
  --bg: #f4f6f8;
  --surface: #ffffff;
  --surface-alt: #f8fafc;
  --line: #e2e7ed;
  --line-strong: #c9d2dc;
  --ink: #1b2430;
  --muted: #57636f;
  --accent: #0f766e;
  --accent-strong: #0a5a53;
  --accent-contrast: #ffffff;
  --accent-soft: #e3f2f0;
  --danger: #b42318;
  --danger-soft: #fef3f2;
  --danger-line: #fecdca;
  --success: #157347;
  --success-soft: #f0fdf4;
  --success-line: #bbf7d0;
  --warn: #775000;
  --neutral-soft: #f1f5f9;
  --neutral-line: #e2e8f0;
  --radius: 0.75rem;
  --radius-sm: 0.5rem;
  --shadow: 0 1px 2px rgba(16, 24, 40, 0.05), 0 1px 3px rgba(16, 24, 40, 0.06);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #13171c;
    --surface: #1a1f25;
    --surface-alt: #20262d;
    --line: #2b333c;
    --line-strong: #3d4854;
    --ink: #e7ebef;
    --muted: #9aa6b2;
    --accent: #5eead4;
    --accent-strong: #99f6e4;
    --accent-contrast: #052e2a;
    --accent-soft: #123f39;
    --danger: #fca5a5;
    --danger-soft: #3a1d1d;
    --danger-line: #5c2b29;
    --success: #86efac;
    --success-soft: #14301f;
    --success-line: #1d4d30;
    --warn: #fcd34d;
    --neutral-soft: #262d35;
    --neutral-line: #333c46;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
  }
}
.wrap { width: 100%; max-width: 62rem; margin-inline: auto; padding-inline: 1.25rem; }
.sr-only, .skip-link:not(:focus) {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.skip-link {
  position: absolute; top: -3rem; left: 0.75rem; z-index: 10;
  padding: 0.5rem 0.875rem; border-radius: 0 0 var(--radius-sm) var(--radius-sm);
  background: var(--accent); color: var(--accent-contrast); font-weight: 600; text-decoration: none;
}
.skip-link:focus { top: 0; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
a { color: var(--accent); text-decoration-thickness: 1px; text-underline-offset: 2px; }
a:hover { color: var(--accent-strong); }
.page-head { display: flex; align-items: center; gap: 0.875rem; padding-block: 2rem 1.5rem; }
.mark {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  width: 2.5rem; height: 2.5rem; border-radius: 0.625rem;
  background: var(--accent); color: var(--accent-contrast);
  font-size: 0.875rem; font-weight: 700; letter-spacing: 0.02em;
}
.page-head__text { min-width: 0; }
.page-head h1 {
  margin: 0; font-size: 1.5rem; line-height: 1.2; font-weight: 650;
  letter-spacing: -0.015em; overflow-wrap: anywhere;
}
.eyebrow {
  margin: 0 0 0.125rem; font-size: 0.8125rem; font-weight: 600;
  letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted);
}
.lede { margin: 0.375rem 0 0; color: var(--muted); max-width: 46rem; }
.table-wrap {
  border: 1px solid var(--line); border-radius: var(--radius);
  background: var(--surface); box-shadow: var(--shadow); overflow: hidden;
}
.games-table { width: 100%; border-collapse: collapse; font-size: 0.9375rem; }
.games-table th {
  padding: 0.75rem 1rem; border-bottom: 1px solid var(--line); background: var(--surface-alt);
  color: var(--muted); font-size: 0.75rem; font-weight: 600; letter-spacing: 0.05em;
  text-align: left; text-transform: uppercase; white-space: nowrap;
}
.games-table td { padding: 0.625rem 1rem; border-bottom: 1px solid var(--line); vertical-align: middle; }
.games-table tbody tr:last-child td { border-bottom: 0; }
.games-table tbody tr:hover { background: var(--surface-alt); }
.game-cell { display: flex; align-items: center; gap: 0.75rem; min-width: 0; }
.thumb, .thumb--empty { flex: none; width: 2.5rem; height: 2.5rem; border-radius: var(--radius-sm); }
.thumb { object-fit: cover; border: 1px solid var(--line); background: var(--surface-alt); }
.thumb--empty { display: inline-block; border: 1px dashed var(--line-strong); background: var(--surface-alt); }
.game-name { font-weight: 550; overflow-wrap: anywhere; }
.type { color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.75rem; }
.status {
  display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.125rem 0.625rem;
  border: 1px solid transparent; border-radius: 999px; font-size: 0.8125rem; font-weight: 600; white-space: nowrap;
}
.status::before { content: ""; width: 0.4375rem; height: 0.4375rem; border-radius: 50%; background: currentColor; }
.status--published { color: var(--success); background: var(--success-soft); border-color: var(--success-line); }
.status--draft { color: var(--warn); background: var(--warn); border-color: transparent; }
.status--other { color: var(--muted); background: var(--neutral-soft); border-color: var(--neutral-line); }
.actions { text-align: right; white-space: nowrap; }
.link-btn {
  display: inline-block; padding: 0.3125rem 0.75rem; border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm); color: var(--ink); font-size: 0.875rem; font-weight: 600;
  text-decoration: none; white-space: nowrap;
}
.link-btn:hover { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
.empty { padding: 3rem 1.5rem; border: 1px dashed var(--line-strong); border-radius: var(--radius); background: var(--surface); text-align: center; }
.empty__title { margin: 0 0 0.375rem; font-size: 1.0625rem; font-weight: 650; }
.empty__text { margin: 0; color: var(--muted); }
.panel {
  max-width: 40rem; padding: 1.5rem; border: 1px solid var(--line);
  border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow);
}
.message { margin: 0; }
.notice { margin-bottom: 1.25rem; padding: 0.75rem 0.875rem; border: 1px solid transparent; border-radius: var(--radius-sm); font-size: 0.9375rem; }
.notice--error { color: var(--danger); background: var(--danger-soft); border-color: var(--danger-line); }
.notice--success { color: var(--success); background: var(--success-soft); border-color: var(--success-line); }
.preview {
  display: flex; align-items: center; gap: 1rem; margin-bottom: 1.5rem; padding: 1rem;
  border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface-alt);
}
.preview img {
  width: 3.5rem; height: 3.5rem; border: 1px solid var(--line);
  border-radius: 0.625rem; background: var(--surface); object-fit: cover;
}
.preview__label { color: var(--muted); font-size: 0.875rem; }
.field { margin-bottom: 1.25rem; }
.field:last-of-type { margin-bottom: 1.5rem; }
.field label { display: block; margin-bottom: 0.375rem; font-size: 0.875rem; font-weight: 600; }
.field input[type="text"], .field input[type="file"] {
  width: 100%; padding: 0.5rem 0.75rem; border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm); background: var(--surface); color: var(--ink);
  font: inherit; font-size: 0.9375rem;
}
.field input[type="text"]:focus, .field input[type="file"]:focus {
  outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft);
}
.field input[type="file"] { padding: 0.375rem; }
.field input[type="file"]::file-selector-button {
  margin-right: 0.75rem; padding: 0.375rem 0.75rem; border: 1px solid var(--line-strong);
  border-radius: 0.375rem; background: var(--surface-alt); color: var(--ink);
  font: inherit; font-size: 0.875rem; cursor: pointer;
}
.help { margin: 0.375rem 0 0; color: var(--muted); font-size: 0.8125rem; }
.btn {
  display: inline-block; padding: 0.5rem 1rem; border: 1px solid transparent;
  border-radius: var(--radius-sm); background: var(--accent); color: var(--accent-contrast);
  font: inherit; font-size: 0.9375rem; font-weight: 600; line-height: 1.25; cursor: pointer;
}
.btn:hover { background: var(--accent-strong); }
.back { margin: 1.25rem 0 0; }
.foot { margin-top: 3rem; padding-block: 1.25rem; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.8125rem; }
.foot p { margin: 0; }
@media (max-width: 40rem) {
  .wrap { padding-inline: 1rem; }
  .page-head { align-items: flex-start; padding-block: 1.5rem 1.25rem; }
  .page-head h1 { font-size: 1.3125rem; }
  .table-wrap { border: 0; background: transparent; box-shadow: none; overflow: visible; }
  .games-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
  .games-table, .games-table tbody, .games-table tr, .games-table td { display: block; width: 100%; }
  .games-table tr { margin-bottom: 0.75rem; padding: 0.5rem 0.875rem; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow); }
  .games-table td { padding: 0.375rem 0; border-bottom: 0; }
  .games-table td::before { content: attr(data-label); display: block; margin-bottom: 0.125rem; color: var(--muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; }
  .games-table td[data-label="Actions"] { padding-top: 0.625rem; }
  .actions { text-align: left; }
  .panel { padding: 1.125rem; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; scroll-behavior: auto !important; }
}
`;
