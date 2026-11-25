import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('remote Blockly MCP authenticates, compiles, and rejects stale updates', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'blockly-mcp-'));
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures/mcp-blockly.ts')], {
    cwd: path.join(import.meta.dir, '..'),
    env: { ...process.env, DATABASE_PATH: path.join(root, 'test.sqlite'), NODE_ENV: 'test', LOG_LEVEL: 'error',
      MCP_BLOCKLY_TOKEN: 'test-only-token-0123456789-abcdefgh', UDP_DISCOVERY_ENABLED: 'false' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  } finally {
    clearTimeout(timer);
    child.kill();
    rmSync(root, { recursive: true, force: true });
  }
}, 35000);

test('remote Blockly MCP is disabled without a token', async () => {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures/mcp-blockly-disabled.ts')], {
    cwd: path.join(import.meta.dir, '..'),
    env: { ...process.env, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error',
      MCP_BLOCKLY_TOKEN: '', UDP_DISCOVERY_ENABLED: 'false' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  } finally { clearTimeout(timer); child.kill(); }
}, 35000);