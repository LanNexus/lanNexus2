import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { withTransferCancellation } from '@/shared/utils/transfer-cancellation';

function endpoints(aborted = false) {
  const req = Object.assign(new EventEmitter(), { aborted });
  const res = Object.assign(new EventEmitter(), { destroyed: false });
  return { req, res, request: req as unknown as Request, response: res as unknown as Response };
}

describe('transfer disconnect cancellation', () => {
  it.each(['aborted', 'close'])('propagates %s to remote work and removes listeners afterward', async event => {
    const { req, res, request, response } = endpoints();
    let captured: AbortSignal | undefined;
    const result = await withTransferCancellation(request, response, async signal => {
      captured = signal;
      expect(signal.aborted).toBe(false);
      (event === 'aborted' ? req : res).emit(event);
      expect(signal.aborted).toBe(true);
      expect(signal.reason.message).toContain('disconnected');
      return 'work ended';
    });
    expect(result).toBe('work ended');
    expect(captured?.aborted).toBe(true);
    expect(req.listenerCount('aborted')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
  });

  it('passes an already-aborted signal when the client disconnected before work began', async () => {
    const { request, response } = endpoints(true);
    await withTransferCancellation(request, response, async signal => {
      expect(signal.aborted).toBe(true);
    });
  });

  it('preserves the work error and removes listeners when remote work rejects', async () => {
    const { req, res, request, response } = endpoints();
    const failure = new Error('remote transfer failed');
    await expect(withTransferCancellation(request, response, async () => { throw failure; })).rejects.toBe(failure);
    expect(req.listenerCount('aborted')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
  });
});
