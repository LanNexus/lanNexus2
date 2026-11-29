import { join } from 'node:path';
import { projectRoot, resolveConfig } from './config';
import { AgentLogger } from './logger';
import { Agent } from './core/agent';
import { discoverController } from './api/discovery';

async function main(): Promise<void> {
  let config: ReturnType<typeof resolveConfig>;
  try {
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

void main();
