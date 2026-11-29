import type { Request, Response, RequestHandler } from 'express';
import { rm, statfs } from 'node:fs/promises';
import { env } from '@/config';
import { BadRequestError, ServiceUnavailableError } from '@/shared/errors';
import { acquireTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';

interface Ingestion { lease: TransferLease; signal: AbortSignal; committed: boolean }
const requests = new WeakMap<Request, Ingestion>();
export const getIngestionLease = (req: Request) => requests.get(req)?.lease;
export const getIngestionSignal = (req: Request) => requests.get(req)?.signal;
/** Persisted server references must survive an error/disconnect after DB commit. */
export function commitIngestion(req: Request): void {
  const state = requests.get(req);
  if (state) state.committed = true;
}

interface IngestionOptions { directory: string; maxBytes: number | null }
type Work = (req: Request, res: Response) => Promise<unknown>;

/** Own parsing AND terminal work: response close alone never releases an active writer/hash. */
export function ingestUpload(options: IngestionOptions, parse: RequestHandler | null, work: Work): RequestHandler {
  return (req, res, next) => {
    const run = async () => {
      const lease = acquireTransferLease();
      const controller = new AbortController();
      const timeout = AbortSignal.timeout(env.HTTP_TRANSFER_TIMEOUT_MS);
      const state: Ingestion = { lease, signal: controller.signal, committed: false };
      requests.set(req, state);
      let succeeded = false;
      const onRequestError = (error: Error) => controller.abort(error);
      const abort = () => {
        controller.abort(new Error('Upload cancelled'));
        // Make Multer settle its storage cleanup, rather than releasing on this event.
        if (!req.complete && !req.destroyed) {
          // destroy(error) may emit after preflight has unwound and removed its
          // listeners, before Multer ever installed its own request error handler.
          req.once('error', () => {});
          req.destroy(new Error('Upload cancelled'));
        }
      };
      req.on('error', onRequestError);
      req.once('aborted', abort);
      res.once('close', abort);
      timeout.addEventListener('abort', abort, { once: true });
      try {
        if (req.aborted || res.destroyed) abort();
        controller.signal.throwIfAborted();
        // Do not trust Content-Length to reduce the reservation: unknown/chunked
        // and small declared uploads must pass the same conservative volume check.
        // Explicitly uncapped uploads retain admission, deadlines and cleanup,
        // but have no maximum from which to derive a disk reservation or size cap.
        if (options.maxBytes !== null) {
          const disk = await statfs(options.directory);
          if (options.maxBytes > disk.bavail * disk.bsize) throw new ServiceUnavailableError('Insufficient free disk space for an upload');
          const declared = Number(req.headers['content-length']);
          if (declared > options.maxBytes + 1024 * 1024) throw new BadRequestError('Upload exceeds the transfer size limit');
        }
        controller.signal.throwIfAborted();
        if (parse) {
          await new Promise<void>((resolve, reject) => {
            // Three-argument middleware reports failures via next(err), not rejection.
            try { parse(req, res, error => error ? reject(error) : resolve()); }
            catch (error) { reject(error); }
          });
        }
        controller.signal.throwIfAborted();
        res.status(201);
        const result = await work(req, res);
        controller.signal.throwIfAborted();
        if (!res.headersSent && !res.destroyed && result !== undefined) res.json(result);
        succeeded = true;
      } finally {
        req.off('aborted', abort);
        req.off('error', onRequestError);
        res.off('close', abort);
        timeout.removeEventListener('abort', abort);
        try {
          if (!succeeded && !state.committed && req.file?.path) await rm(req.file.path, { force: true });
        } finally {
          requests.delete(req);
          lease.release();
        }
      }
    };
    // createAsyncRouter intentionally does not wrap three-argument middleware.
    void run().catch(next);
  };
}
