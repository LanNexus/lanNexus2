import { createServer, type Socket } from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { windowsHelper, requireBackend } from './platform';

/** Private control transport, never multiplexed with administrator stdout. */
export async function spawnWindowsWorker(source: string, root: string, env: Record<string, string>, receipt: string): Promise<ChildProcess> {
  requireBackend();
  const pipe = `\\\\.\\pipe\\lannexus-${randomBytes(32).toString('hex')}`;
  let child: ChildProcess;
  let connection: Socket | undefined;
  const server = createServer(socket => {
    if (connection) { socket.destroy(); return; }
    connection = socket;
    let buffered = '';
    socket.on('error', () => child.stdin?.end());
    socket.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      if (Buffer.byteLength(buffered) > 16384) { socket.destroy(); child.stdin?.end(); return; }
      let end: number;
      while ((end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
        try { child.emit('message', JSON.parse(line)); }
        catch { socket.destroy(); child.stdin?.end(); return; }
      }
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve); });
  child = spawn(windowsHelper, [process.execPath, source, root, receipt], {
    cwd: root, env: { ...env, LANNEXUS_EVENT_PIPE: pipe }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const close = () => { connection?.destroy(); server.close(); };
  child.once('exit', close); child.once('error', close);
  return child;
}
