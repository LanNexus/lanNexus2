import { resolveConfig, type AgentConfig } from './config';
import { AgentLogger } from './logger';
import { Agent } from './core/agent';

function main(): void {
  let config: AgentConfig;
  try {
    config = resolveConfig(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const logger = new AgentLogger({ dataDir: config.dataDir, level: config.logLevel });
  const agent = new Agent(config, logger);

  agent.start().catch((error: unknown) => {
    logger.error('The agent failed to start', error);
    process.exit(1);
  });
}

main();
