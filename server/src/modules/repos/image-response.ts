import { BadGatewayError } from '@/shared/errors';

/** Buffer only a bounded image, never an unbounded upstream response. */
export async function readImageWithLimit(response: Response, maxBytes: number): Promise<Buffer> {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new BadGatewayError('Repository image is too large');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  // Grow bounded storage instead of retaining arbitrarily many tiny chunks.
  let buffer = Buffer.alloc(0);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const nextSize = size + value.byteLength;
      if (nextSize > maxBytes) throw new BadGatewayError('Repository image is too large');
      if (nextSize > buffer.length) {
        const next = Buffer.allocUnsafe(Math.min(maxBytes, Math.max(64 * 1024, buffer.length * 2, nextSize)));
        buffer.copy(next, 0, 0, size);
        buffer = next;
      }
      buffer.set(value, size);
      size = nextSize;
    }
    return buffer.subarray(0, size);
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof BadGatewayError) throw error;
    throw new BadGatewayError('Unable to read repository image');
  } finally { reader.releaseLock(); }
}
