import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

const scenarios = {
  rejecting: 'process-alive reports and heartbeats cannot announce an unqueryable server',
  delayed: 'GameDig readiness is published only after a successful query',
  stopped: 'an in-flight probe cannot resurrect a server stopped meanwhile',
  reassigned: 'an in-flight probe cannot promote a server reassigned meanwhile',
  timeout: 'readiness timeout requests managed stop and waits for the final report',
  process: 'servers without GameDig retain process-based readiness',
  cached: 'get-or-start rechecks legacy running servers despite a cached success',
  stopping: 'get-or-start never reuses a stopping server for installation',
  concurrentstart: 'concurrent manual starts dispatch only one authenticated start command',
  concurrentnewinstall: 'concurrent get-or-start requests create one server and dispatch one install',
  concurrentexistinginstall: 'concurrent get-or-start requests claim an existing uninstalled server once',
  steammanual: 'manual SteamCMD install dispatches the app ID without a ZIP',
  steamautomatic: 'get-or-start installs an existing SteamCMD server without a ZIP',
  latestoprejection: 'late timeout-stop rejection cannot overwrite an authenticated stopped report',
  restartdeadline: 'coordinator restart and heartbeats preserve the original durable readiness deadline',
};

for (const [scenario, name] of Object.entries(scenarios)) {
  test(name, async () => {
    const root = mkdtempSync('/tmp/opencode/server-readiness-');
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures/server-readiness-integration.ts')], {
      cwd: path.join(import.meta.dir, '..'),
      env: { ...process.env, DATABASE_PATH: path.join(root, 'controller.sqlite'),
        READINESS_SCENARIO: scenario, NODE_ENV: 'test', LOG_LEVEL: 'error',
        UDP_DISCOVERY_ENABLED: 'false', DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '',
        GAMEDIG_SSRF_DENY_PRIVATE: 'false', GAMEDIG_CACHE_TTL_MS: '60000',
        SERVER_STARTING_TIMEOUT_MS: ['timeout', 'latestoprejection'].includes(scenario) ? '300'
          : scenario === 'restartdeadline' ? '1200' : '10000',
        AGENT_HTTP_TIMEOUT_MS: '1000' }, stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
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
  }, 20_000);
}
