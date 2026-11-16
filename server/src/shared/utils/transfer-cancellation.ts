import type { Request, Response } from 'express';

/** The response remains open throughout remote work, unlike the parsed request body. */
export async function withTransferCancellation<T>(req: Request, res: Response, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('Transfer client disconnected'));
  req.once('aborted', abort);
  res.once('close', abort);
  if (req.aborted || res.destroyed) abort();
  try { return await work(controller.signal); }
  finally { req.off('aborted', abort); res.off('close', abort); }
}
