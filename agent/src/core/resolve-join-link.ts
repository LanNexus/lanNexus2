import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { AgentConfig } from '../config';
import { isStandalone, lifecycleWorkerFlag, workerEnvironment } from './platform';

export async function resolveJoinLink(config: AgentConfig, agentId: number, serverId: number, joinScript: string): Promise<string | null> {
  const namespace = new Bun.CryptoHasher('sha256').update(config.server).digest('hex');
  const root = resolve(config.dataDir, 'instances', namespace, String(agentId), String(serverId));
  const args = isStandalone ? [lifecycleWorkerFlag] : ['--no-env-file', resolve(import.meta.dir, 'script-worker.ts')];
  return new Promise(resolveResult => {
    const worker = spawn(process.execPath, args, {
      cwd: root, env: workerEnvironment(root), windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
    });
    let settled = false;
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (worker.pid && worker.exitCode === null && worker.signalCode === null) {
        try { process.kill(process.platform === 'win32' ? worker.pid : -worker.pid, 'SIGKILL'); } catch { /* Already exited. */ }
      }
      resolveResult(result);
    };
    const timer = setTimeout(() => finish(null), 8500);
    worker.on('message', (message: { type?: string; link?: unknown } | null) => {
      if (message?.type === 'join-link' && typeof message.link === 'string' && message.link.length <= 2048) finish(message.link);
    });
    worker.once('error', () => finish(null));
    worker.once('exit', () => finish(null));
    worker.stdin?.on('error', () => finish(null));
    worker.stdin?.end(JSON.stringify({ root, joinScript }));
  });
}
