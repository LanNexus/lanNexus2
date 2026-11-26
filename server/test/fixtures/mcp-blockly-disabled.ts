import assert from 'node:assert/strict';
import { createApp } from '../../src/app';

const listener = createApp().listen(0, '127.0.0.1');
await new Promise<void>((resolve) => listener.once('listening', resolve));
try {
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/mcp/blockly`, {
    method: 'POST', headers: { authorization: 'Bearer a-test-token', 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 404);
} finally {
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
}