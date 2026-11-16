import { describe, expect, it } from 'bun:test';
import { BadGatewayError } from '@/shared/errors';
import { readImageWithLimit } from './image-response';

describe('bounded repository image response', () => {
  it('rejects an oversized declared length without reading, and cancels upstream', async () => {
    let pulled = 0; let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull() { pulled++; }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    await expect(readImageWithLimit(new Response(body, { headers: { 'content-length': '100' } }), 4)).rejects.toBeInstanceOf(BadGatewayError);
    expect(pulled).toBe(0); expect(cancelled).toBe(true);
  });

  for (const contentLength of [undefined, '1']) {
    it(`counts actual chunk bytes with ${contentLength ? 'a false small' : 'no'} declared length`, async () => {
      let cancelled = false; let pulled = 0;
      const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(3)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
      const response = new Response(body, { headers: contentLength ? { 'content-length': contentLength } : {} });
      await expect(readImageWithLimit(response, 4)).rejects.toMatchObject({ statusCode: 502, message: 'Repository image is too large' });
      expect(pulled).toBe(2); expect(cancelled).toBe(true);
    });
  }

  it('returns an exact-cap image unchanged without arrayBuffer()', async () => {
    const response = new Response(new Uint8Array([1, 2, 3, 4]));
    Object.defineProperty(response, 'arrayBuffer', { value: () => { throw new Error('Unbounded reader must not be used'); } });
    expect(await readImageWithLimit(response, 4)).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it('maps stream failures to a gateway error', async () => {
    const body = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('upstream failed')); } });
    await expect(readImageWithLimit(new Response(body), 4)).rejects.toMatchObject({ statusCode: 502, message: 'Unable to read repository image' });
  });
});
