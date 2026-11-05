/**
 * Self-contained upload page for the repo service.
 *
 * Markup, styles, and behaviour live in one template literal so the service
 * needs no static-file pipeline, build step, or external assets. Values that
 * vary at runtime (game names, sizes, API errors) are rendered client-side
 * with textContent/DOM APIs; nothing user-controlled is concatenated into HTML.
 */
export function renderIndexPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="description" content="Upload a lanNexus2 game export ZIP to this repository.">
<title>lanNexus2 Game Repo</title>
<style>
:root {
  --bg: #f3f3ef;
  --surface: #ffffff;
  --surface-alt: #fafafa;
  --ink: #1d1d1a;
  --muted: #67675f;
  --line: #ddddd5;
  --accent: #0f6a5a;
  --accent-strong: #0a4f43;
  --accent-tint: #eaf3ef;
  --accent-line: #bad7cd;
  --danger: #a4271b;
  --danger-tint: #fcecea;
  --danger-line: #edc4bf;
  --warn: #775000;
  --warn-tint: #fdf4dc;
  --warn-line: #ecd69b;
  --radius: 8px;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
}

* { box-sizing: border-box; }

html { color-scheme: light; }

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
  max-width: 780px;
  margin: 0 auto;
  padding: 56px 24px 72px;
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
}
.lede {
  margin: 14px 0 0;
  max-width: 62ch;
  color: var(--muted);
}
.rule { height: 1px; background: var(--line); margin: 26px 0 22px; }

/* Panels */
.panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 22px 24px 24px;
}
.panel + .panel { margin-top: 18px; }
.panel-title { margin: 0; font-size: 16px; letter-spacing: -0.005em; }
.panel-note { margin: 5px 0 0; color: var(--muted); font-size: 14px; }
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

/* Form */
.field { margin-top: 16px; }
.field > label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.file-input {
  display: block;
  width: 100%;
  padding: 8px;
  font: inherit;
  font-size: 14px;
  color: var(--ink);
  background: var(--surface-alt);
  border: 1px solid var(--line);
  border-radius: 6px;
}
.file-input::file-selector-button {
  margin-right: 10px;
  padding: 7px 12px;
  font: inherit;
  font-size: 13px;
  color: var(--ink);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 5px;
  cursor: pointer;
}
.file-input::file-selector-button:hover { background: #f0f0ea; }
.help {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}
.help code {
  padding: 0 4px;
  font-family: var(--mono);
  font-size: 0.9em;
  background: #f0f0ea;
  border: 1px solid #e3e3db;
  border-radius: 4px;
}

.form-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-top: 16px;
}
.btn {
  padding: 9px 18px;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  border: 1px solid transparent;
  border-radius: 6px;
  cursor: pointer;
}
.btn-primary {
  color: #ffffff;
  background: var(--accent);
  border-color: var(--accent);
}
.btn-primary:hover:not(:disabled) {
  background: var(--accent-strong);
  border-color: var(--accent-strong);
}
.btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }
.btn-ghost {
  padding: 6px 12px;
  font-weight: 500;
  color: var(--ink);
  background: var(--surface);
  border-color: var(--line);
}
.btn-ghost:hover:not(:disabled) { background: #f2f2ec; }
.btn-ghost:disabled { opacity: 0.55; cursor: not-allowed; }
.selected {
  margin: 0;
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--muted);
  word-break: break-all;
}

/* Progress */
.progress {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 14px;
}
.progress[hidden] { display: none; }
.progress-track {
  position: relative;
  flex: 0 1 240px;
  height: 4px;
  overflow: hidden;
  background: #e6e6df;
  border-radius: 999px;
}
.progress-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -40%;
  width: 40%;
  background: var(--accent);
  border-radius: 999px;
  animation: progress-slide 1.25s ease-in-out infinite alternate;
}
@keyframes progress-slide {
  from { transform: translateX(0); }
  to { transform: translateX(350%); }
}
.progress-label {
  margin: 0;
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--muted);
}
@media (prefers-reduced-motion: reduce) {
  .progress-bar { animation: none; left: 0; width: 100%; opacity: 0.45; }
}

/* Result */
.result { margin-top: 18px; }
.result:empty { margin-top: 0; }
.result-inner {
  padding: 14px 16px;
  font-size: 14px;
  border: 1px solid;
  border-radius: 6px;
}
.result-inner.ok { background: var(--accent-tint); border-color: var(--accent-line); }
.result-inner.dup { background: var(--warn-tint); border-color: var(--warn-line); }
.result-inner.err { background: var(--danger-tint); border-color: var(--danger-line); }
.result-title { margin: 0; font-weight: 600; }
.result-inner.ok .result-title { color: var(--accent-strong); }
.result-inner.dup .result-title { color: var(--warn); }
.result-inner.err .result-title { color: var(--danger); }
.result-message { margin: 4px 0 0; }
.kv {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr);
  gap: 3px 12px;
  margin: 10px 0 0;
}
.kv dt {
  padding-top: 3px;
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
.kv dd { margin: 0; min-width: 0; word-break: break-word; }
.mono { font-family: var(--mono); font-size: 12.5px; }
.result-details {
  margin: 10px 0 0;
  padding-left: 18px;
  color: var(--muted);
}
.result-details li { margin: 2px 0; font-size: 13px; }
.result-actions { margin: 12px 0 0; }

/* Game list */
.list-status {
  min-height: 1.4em;
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 13px;
}
.games {
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--line);
}
.game {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 18px;
  padding: 13px 6px;
  border-bottom: 1px solid var(--line);
}
.game:hover { background: #fafaf6; }
.game-main { min-width: 0; }
.game-name {
  display: block;
  font-size: 14.5px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.game-sub {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 5px;
}
.tag {
  display: inline-block;
  padding: 0 6px;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.06em;
  line-height: 19px;
  color: var(--muted);
  text-transform: uppercase;
  white-space: nowrap;
  background: #fbfbf9;
  border: 1px solid var(--line);
  border-radius: 4px;
}
.meta-text {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.game-side {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 14px;
}
.game-size {
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.download {
  padding: 5px 10px;
  font-size: 13px;
  color: var(--accent-strong);
  text-decoration: none;
  white-space: nowrap;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 5px;
}
.download:hover {
  background: var(--accent-tint);
  border-color: var(--accent-line);
}
.empty {
  padding: 22px 6px;
  color: var(--muted);
  font-size: 14px;
}

/* Footer */
.foot {
  margin-top: 22px;
  color: var(--muted);
  font-size: 12.5px;
}
.foot a { color: var(--accent-strong); }

:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 3px;
}

@media (max-width: 540px) {
  .page { padding: 32px 16px 56px; }
  .panel { padding: 18px 16px 20px; }
  .panel-head { flex-direction: column; }
  .game { flex-direction: column; align-items: flex-start; }
  .game-side { width: 100%; justify-content: space-between; }
}
</style>
</head>
<body>
<main class="page">
  <header class="masthead">
    <p class="eyebrow">lanNexus2</p>
    <h1>Game Repository</h1>
    <p class="lede">Upload a lanNexus2 game export ZIP to add it to this repository. The archive is validated, checksummed, and made available for download to clients on this network.</p>
  </header>

  <div class="rule" role="presentation"></div>

  <section class="panel" aria-labelledby="upload-title">
    <h2 class="panel-title" id="upload-title">Upload a game</h2>
    <p class="panel-note">Select a <code>.zip</code> exported by the lanNexus2 client.</p>

    <form id="upload-form">
      <div class="field">
        <label for="game-file">Game export ZIP</label>
        <input
          class="file-input"
          type="file"
          id="game-file"
          name="file"
          accept=".zip,application/zip"
          required
          aria-describedby="file-help"
        >
        <p class="help" id="file-help">
          The archive must contain <code>manifest.json</code> at its root. Re-uploading
          identical content is skipped automatically.
        </p>
      </div>

      <div class="form-actions">
        <button class="btn btn-primary" id="submit-btn" type="submit">Upload ZIP</button>
        <p class="selected" id="selected-file" aria-live="polite"></p>
      </div>

      <div class="progress" id="progress" hidden>
        <span class="progress-track" aria-hidden="true"><span class="progress-bar"></span></span>
        <p class="progress-label" id="progress-label">Uploading...</p>
      </div>

      <div class="result" id="result" role="status" aria-live="polite"></div>
    </form>
  </section>

  <section class="panel" aria-labelledby="library-title">
    <div class="panel-head">
      <div>
        <h2 class="panel-title" id="library-title">Indexed games</h2>
        <p class="panel-note">Up to the first 100 entries, ordered by name.</p>
      </div>
      <button class="btn btn-ghost" id="refresh" type="button">Refresh</button>
    </div>

    <p class="list-status" id="list-status" role="status" aria-live="polite">Loading games...</p>
    <ul class="games" id="games"></ul>
  </section>

  <footer class="foot">
    lanNexus2 repo service &middot; <a href="/">Admin</a> &middot; <a href="/games">JSON API</a> &middot; <a href="/health">Health</a>
  </footer>
</main>

<script>
(function () {
  'use strict';

  var form = document.getElementById('upload-form');
  var fileInput = document.getElementById('game-file');
  var submitBtn = document.getElementById('submit-btn');
  var selectedEl = document.getElementById('selected-file');
  var progressEl = document.getElementById('progress');
  var progressLabel = document.getElementById('progress-label');
  var resultEl = document.getElementById('result');
  var listEl = document.getElementById('games');
  var listStatusEl = document.getElementById('list-status');
  var refreshBtn = document.getElementById('refresh');

  if (!form || !fileInput || !submitBtn || !selectedEl || !progressEl ||
      !progressLabel || !resultEl || !listEl || !listStatusEl || !refreshBtn) {
    return;
  }

  var uploading = false;

  // Build nodes with textContent only: game names and API errors are untrusted
  // input and must never be parsed as markup.
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return '--';
    if (bytes < 1024) return String(bytes) + ' B';
    var units = ['KiB', 'MiB', 'GiB', 'TiB'];
    var value = bytes / 1024;
    var unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    var rounded = Math.round(value * 10) / 10;
    return String(rounded) + ' ' + units[unitIndex];
  }

  function formatDate(iso) {
    if (typeof iso !== 'string' || iso.length === 0) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  // downloadUrl comes from the API, but only http(s) links are wired up so a
  // hostile value can never become a javascript: navigation.
  function safeHref(url) {
    try {
      var parsed = new URL(url, window.location.origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
    } catch (error) {
      /* fall through to the inert fallback */
    }
    return '#';
  }

  function collectMessages(value, prefix, out, depth) {
    if (value === null || value === undefined || depth > 4) return;
    if (typeof value === 'string') {
      var text = prefix ? prefix + ': ' + value : value;
      if (text.length > 0) out.push(text);
      return;
    }
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i += 1) collectMessages(value[i], prefix, out, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      var keys = Object.keys(value);
      for (var j = 0; j < keys.length; j += 1) {
        var key = keys[j];
        collectMessages(value[key], prefix ? prefix + '.' + key : key, out, depth + 1);
      }
    }
  }

  function appendKv(list, term, value) {
    list.appendChild(el('dt', null, term));
    list.appendChild(el('dd', 'mono', value));
  }

  function showResult(kind, title, message, details) {
    resultEl.setAttribute('aria-live', kind === 'err' ? 'assertive' : 'polite');
    var box = el('div', 'result-inner ' + kind);
    box.appendChild(el('p', 'result-title', title));
    if (message) box.appendChild(el('p', 'result-message', message));
    var messages = [];
    collectMessages(details, '', messages, 0);
    if (messages.length > 0) {
      var ul = el('ul', 'result-details');
      for (var i = 0; i < messages.length; i += 1) ul.appendChild(el('li', null, messages[i]));
      box.appendChild(ul);
    }
    resultEl.replaceChildren(box);
  }

  function showSuccess(added, game) {
    resultEl.setAttribute('aria-live', 'polite');
    var box = el('div', 'result-inner ' + (added ? 'ok' : 'dup'));
    box.appendChild(el('p', 'result-title', added ? 'Added to repository' : 'Already indexed'));

    var kv = el('dl', 'kv');
    appendKv(kv, 'name', game.name || 'Unknown game');
    if (game.id) appendKv(kv, 'id', game.id);
    if (typeof game.size === 'number') appendKv(kv, 'size', formatBytes(game.size));
    box.appendChild(kv);

    if (game.downloadUrl) {
      var actions = el('p', 'result-actions');
      var link = el('a', 'download', 'Download ZIP');
      link.href = safeHref(game.downloadUrl);
      actions.appendChild(link);
      box.appendChild(actions);
    }
    resultEl.replaceChildren(box);
  }

  function setUploading(state) {
    uploading = state;
    submitBtn.disabled = state;
    progressEl.hidden = !state;
    form.setAttribute('aria-busy', state ? 'true' : 'false');
  }

  async function upload(file) {
    setUploading(true);
    progressLabel.textContent = 'Uploading ' + file.name + '...';
    resultEl.replaceChildren();

    var body = new FormData();
    body.append('file', file, file.name);

    try {
      var response = await fetch('/games', { method: 'POST', body: body });
      var raw = await response.text();
      var payload = null;
      try {
        payload = raw ? JSON.parse(raw) : null;
      } catch (parseError) {
        payload = null;
      }

      if (response.ok) {
        var name = payload && typeof payload.name === 'string' ? payload.name : null;
        var id = payload && typeof payload.id === 'string' ? payload.id : null;
        var downloadUrl = payload && typeof payload.downloadUrl === 'string' ? payload.downloadUrl : null;
        var size = payload && typeof payload.size === 'number' ? payload.size : null;
        showSuccess(response.status === 201, {
          name: name,
          id: id,
          downloadUrl: downloadUrl,
          size: size,
        });
        fileInput.value = '';
        selectedEl.textContent = '';
        loadGames();
      } else if (payload && typeof payload.message === 'string') {
        showResult('err', 'Upload rejected', payload.message, payload.details);
      } else {
        showResult(
          'err',
          'Upload failed (HTTP ' + response.status + ')',
          'The server did not accept the upload and returned an unexpected response.',
          null,
        );
      }
    } catch (error) {
      showResult(
        'err',
        'Upload failed',
        'The server could not be reached. Check your connection and try again.',
        null,
      );
    } finally {
      setUploading(false);
    }
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (uploading) return;
    var file = fileInput.files && fileInput.files[0];
    if (!file) {
      showResult('err', 'No file selected', 'Choose a .zip export to upload.');
      fileInput.focus();
      return;
    }
    upload(file);
  });

  fileInput.addEventListener('change', function () {
    var file = fileInput.files && fileInput.files[0];
    selectedEl.textContent = file ? file.name + ' · ' + formatBytes(file.size) : '';
  });

  function buildGameRow(item) {
    if (!item || typeof item !== 'object') {
      return el('li', 'empty', 'Invalid repository entry.');
    }
    var li = el('li', 'game');

    var main = el('div', 'game-main');
    var name = typeof item.name === 'string' && item.name.length > 0 ? item.name : '(unnamed)';
    main.appendChild(el('span', 'game-name', name));

    var sub = el('div', 'game-sub');
    if (typeof item.type === 'string' && item.type.length > 0) {
      sub.appendChild(el('span', 'tag', item.type));
    }
    if (typeof item.status === 'string' && item.status.length > 0) {
      sub.appendChild(el('span', 'tag', item.status));
    }
    var bits = [];
    if (typeof item.id === 'string' && item.id.length > 0) bits.push(item.id);
    var updated = formatDate(item.updatedAt);
    if (updated) bits.push(updated);
    if (bits.length > 0) sub.appendChild(el('span', 'meta-text', bits.join(' · ')));
    main.appendChild(sub);

    var side = el('div', 'game-side');
    if (typeof item.size === 'number') side.appendChild(el('span', 'game-size', formatBytes(item.size)));
    if (typeof item.downloadUrl === 'string' && item.downloadUrl.length > 0) {
      var link = el('a', 'download', 'Download');
      link.href = safeHref(item.downloadUrl);
      side.appendChild(link);
    }

    li.appendChild(main);
    li.appendChild(side);
    return li;
  }

  function renderGames(items, meta) {
    listEl.replaceChildren();

    if (items.length === 0) {
      listEl.appendChild(el('li', 'empty', 'No games indexed yet. Upload a ZIP above to populate this repository.'));
      listStatusEl.textContent = 'Repository is empty.';
      return;
    }

    var fragment = document.createDocumentFragment();
    for (var i = 0; i < items.length; i += 1) fragment.appendChild(buildGameRow(items[i]));
    listEl.appendChild(fragment);

    var total = meta && typeof meta.total === 'number' ? meta.total : items.length;
    if (total > items.length) {
      listStatusEl.textContent = 'Showing ' + items.length + ' of ' + total + ' indexed games.';
    } else {
      listStatusEl.textContent = items.length + (items.length === 1 ? ' game indexed.' : ' games indexed.');
    }
  }

  async function loadGames() {
    refreshBtn.disabled = true;
    listEl.setAttribute('aria-busy', 'true');
    listStatusEl.textContent = 'Loading games...';
    try {
      var response = await fetch('/games?limit=100&page=1', {
        headers: { Accept: 'application/json' },
      });
      var payload = null;
      try {
        payload = await response.json();
      } catch (parseError) {
        payload = null;
      }
      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        throw new Error('Unexpected response');
      }
      renderGames(payload.items, payload.meta);
    } catch (error) {
      listEl.replaceChildren();
      listStatusEl.textContent = 'Could not load the game list. Use Refresh to try again.';
    } finally {
      listEl.removeAttribute('aria-busy');
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener('click', loadGames);
  loadGames();
})();
</script>
</body>
</html>
`;
}
