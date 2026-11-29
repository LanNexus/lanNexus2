import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { projectRoot, resolveConfig } from './config';
import { AgentLogger } from './logger';
import { Agent } from './core/agent';
import { discoverController } from './api/discovery';
import { isStandalone, lifecycleWorkerFlag } from './core/platform';

async function main(): Promise<void> {
  let config: ReturnType<typeof resolveConfig>;
  try {
    if (isStandalone) {
      // Automatic env loading is disabled in the binary so the worker cannot
      // load files from its install directory. Only the agent reads this file.
      const envFile = Bun.file(join(projectRoot(), '.env'));
      if (await envFile.exists()) {
        for (const [key, value] of Object.entries(parseEnv(await envFile.text()))) {
          process.env[key] ??= value;
        }
      }
    }
    config = resolveConfig(process.argv.slice(2));
  } catch (error) {
    const bootstrap = new AgentLogger({
      dataDir: join(projectRoot(), 'data'),
      level: 'error',
    });
    bootstrap.error(error instanceof Error ? error.message : String(error));
    await bootstrap.close();
    process.exit(1);
  }

  const logger = new AgentLogger({ dataDir: config.dataDir, level: config.logLevel });
  try {
    const { server: initialServer, serverSource, ...agentOptions } = config;
    let server = initialServer;
    if (server === null) {
      logger.info('Looking for a LanNexus controller via UDP discovery');
      server = await discoverController();
      logger.info(`Controller address: ${server} (found via UDP discovery)`);
    } else if (serverSource === 'saved') {
      logger.info(`Controller address: ${server} (from saved agent state; UDP discovery skipped)`);
    } else {
      logger.info(`Controller address: ${server} (from --server or AGENT_SERVER; UDP discovery skipped)`);
    }
    await new Agent({ ...agentOptions, server }, logger).start();
  } catch (error) {
    logger.error('The agent failed to start', error);
    await logger.close();
    process.exit(1);
  }
}

if (isStandalone && process.argv[2] === lifecycleWorkerFlag) {
  if (!process.connected) {
    console.error('The lifecycle worker requires an agent IPC channel');
    process.exit(1);
  }
  await import('./core/script-worker');
} else {
  void main();
}
