import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Database } from 'bun:sqlite';
import { rm } from 'node:fs/promises';
import type { AppConfig } from '@/config';
import type { GameRow } from '@/db/schema';
import { getGameById, listAllGames } from '@/db/games.repository';
import type { IngestService } from '@/ingest/ingest.service';
import { isValidId } from '@/ingest/paths';
import { parseManifest } from '@/ingest/manifest';
import { imageUrl } from '@/shared/images';
import { AppError, NotFoundError, ValidationError } from '@/shared/errors';
import { parseEditForm, type ParsedEditForm } from '@/shared/edit-form';
import { assertSameOrigin } from '@/shared/origin';
import { toSummary } from '@/modules/games/games.resource';
import {
  updateGameNameAndIcon,
  type UpdateGameNameIconInput,
} from '@/modules/games/game-update';
import { renderEditPage, renderHomePage, renderNotFoundPage } from './admin.view';

export interface AdminControllerDeps {
  config: AppConfig;
  db: Database;
  ingest: IngestService;
}

const HTML_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src http: https:; form-action 'self'; base-uri 'none'",
};

function html(c: Context, body: string, status: ContentfulStatusCode = 200) {
  return c.body(body, status, HTML_HEADERS);
}

function renderEditError(
  c: Context,
  row: GameRow,
  message: string,
  publicUrl: string,
  status: ContentfulStatusCode = 400,
) {
  const manifest = parseManifest(row.manifest);
  return html(
    c,
    renderEditPage({
      id: row.id,
      name: manifest.name,
      iconUrl: imageUrl(manifest.icon, row.id, publicUrl),
      error: message,
    }),
    status,
  );
}

export function createAdminController(deps: AdminControllerDeps) {
  const { config, db, ingest } = deps;
  const publicUrl = config.REPO_PUBLIC_URL;

  function findRow(rawId: string | undefined): GameRow | null {
    if (!rawId || !isValidId(rawId)) return null;
    return getGameById(db, rawId) ?? null;
  }

  function editPageData(row: GameRow, saved = false) {
    const manifest = parseManifest(row.manifest);
    return {
      id: row.id,
      name: manifest.name,
      iconUrl: imageUrl(manifest.icon, row.id, publicUrl),
      saved,
    };
  }

  return {
    home(c: Context) {
      const games = listAllGames(db).map((row) =>
        toSummary(row, parseManifest(row.manifest), publicUrl),
      );
      return html(c, renderHomePage(games));
    },

    edit(c: Context) {
      const row = findRow(c.req.param('id'));
      if (!row) return html(c, renderNotFoundPage('Game not found'), 404);
      return html(c, renderEditPage(editPageData(row, c.req.query('saved') === '1')));
    },

    async updateForm(c: Context) {
      // The form is served by this app, so legitimate submissions are
      // same-origin. Reject cross-site pages before consuming the body.
      assertSameOrigin(c, config.REPO_PUBLIC_URL);

      const row = findRow(c.req.param('id'));
      if (!row) return html(c, renderNotFoundPage('Game not found'), 404);

      let submission: ParsedEditForm;
      try {
        submission = await parseEditForm(c.req.raw, config.REPO_TMP_DIR);
      } catch (err) {
        if (err instanceof ValidationError) {
          return renderEditError(c, row, err.message, publicUrl);
        }
        throw err;
      }

      try {
        const input: UpdateGameNameIconInput = {};
        if (submission.name !== undefined) input.name = submission.name;
        if (submission.iconPath !== undefined) {
          input.icon = Bun.file(submission.iconPath);
        }

        await ingest.runExclusive(row.id, () =>
          updateGameNameAndIcon({ config, db }, row.id, input),
        );
      } catch (err) {
        if (err instanceof ValidationError) {
          return renderEditError(c, row, err.message, publicUrl);
        }
        if (err instanceof NotFoundError) {
          return html(c, renderNotFoundPage('Game not found'), 404);
        }
        if (err instanceof AppError) {
          return renderEditError(
            c,
            row,
            'Something went wrong. Please try again.',
            publicUrl,
            err.statusCode as ContentfulStatusCode,
          );
        }
        throw err;
      } finally {
        await rm(submission.uploadDir, { recursive: true, force: true }).catch(() => undefined);
      }

      return c.redirect(`/games/${row.id}/edit?saved=1`, 303);
    },
  };
}
