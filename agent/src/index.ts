import { join } from 'node:path';
import { projectRoot, resolveConfig, type AgentConfig } from './config';
import { AgentLogger } from './logger';
import { Agent } from './core/agent';

async function main(): Promise<void> {
  let config: AgentConfig;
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
  const agent = new Agent(config, logger);

  agent.start().catch(async (error: unknown) => {
    logger.error('The agent failed to start', error);
    await logger.close();
    process.exit(1);
  });
}

void main();
