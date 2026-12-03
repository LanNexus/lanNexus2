import { hostname } from 'node:os';
import {
  INFO_INTERVAL_MS,
  loadState,
  platformLabel,
  type AgentConfig,
  type AgentState,
} from '../config';
import type { AgentLogger } from '../logger';
import { ServerClient } from '../api/server-client';
import { startHttpServer, type HttpServerHandle } from '../api/http-server';
import { JobRunner } from './job-runner';

/**
 * The agent process: registers with the central server, serves the lifecycle
 * HTTP API, and streams logs and host information over the agent WebSocket.
 */
export class Agent {
  private readonly config: AgentConfig;
  private readonly logger: AgentLogger;
  private readonly client: ServerClient;
  private httpServer: HttpServerHandle | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private infoTimer: ReturnType<typeof setInterval> | null = null;
  private stopping = false;
  private runner: JobRunner | null = null;

  constructor(config: AgentConfig, logger: AgentLogger) {
    this.config = config;
    this.logger = logger;

    const saved = loadState(config.dataDir);
    // A saved token only applies to the server it was issued by; a token for a
    // different server would be rejected and force a pointless re-registration.
    const sameServer = saved !== null && saved.serverUrl === config.server;
    const state: AgentState = {
      serverUrl: config.server,
      token: config.token ?? (sameServer ? (saved.token ?? null) : null),
      agentId: sameServer ? (saved.agentId ?? null) : null,
      name: config.name,
    };
    this.client = new ServerClient(config, logger, state);
    this.wireLogSink();
  }

  async start(): Promise<void> {
    // Start the local API immediately so the agent is reachable even while the
    // central server is unreachable.
    this.httpServer = startHttpServer(this.config, this.logger);

    // A failed bind must not reconcile another running agent's journal.
    let runner: JobRunner;
    try {
      runner = new JobRunner(this.config, this.logger, this.client);
    } catch (error) {
      this.httpServer.stop();
      this.httpServer = null;
      throw error;
    }
    this.runner = runner;
    this.client.setLifecycleCommandHandler(command => runner.accept(command));

    if (this.client.token === null) {
      this.logger.info('No agent token found; registering with the server');
      try {
        await this.client.register();
      } catch (error) {
        this.logger.warn('Initial registration failed; retrying in the background', error);
        void this.client.ensureConnected();
      }
    }

    this.client.connect();
    void runner.recover().catch(error => this.logger.error('Lifecycle restart reconciliation failed', error));
    this.startTimers();

    process.on('SIGINT', this.handleShutdownSignal);
    process.on('SIGTERM', this.handleShutdownSignal);

    this.logger.info(
      `Agent ${this.config.name} started: os=${platformLabel()} hostname=${hostname()} ` +
        `ip=${this.config.ip} port=${this.config.port} server=${this.config.server}`,
    );
    if (process.platform === 'linux' && this.config.umuDesktopDisplay) {
      this.logger.info('Desktop display access enabled for UMU server starts');
    }
  }

  /** Stop the HTTP server, close the WebSocket, and clear timers. */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;

    this.logger.info('Stopping the agent');
    process.removeListener('SIGINT', this.handleShutdownSignal);
    process.removeListener('SIGTERM', this.handleShutdownSignal);

    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.infoTimer !== null) {
      clearInterval(this.infoTimer);
      this.infoTimer = null;
    }

    this.client.setLifecycleCommandHandler(null);
    await this.runner?.close();
    this.httpServer?.stop();
    this.httpServer = null;
    // Sink delivery is synchronous; close flushes local transports before the
    // bounded remote drain, and unsent records remain in the durable outbox.
    await this.logger.close();
    await this.client.drainLogs(5_000);
    this.logger.setSink(null);
    this.client.close();
  }

  private startTimers(): void {
    this.heartbeatTimer = setInterval(() => {
      this.client.heartbeat();
    }, this.config.interval);

    this.infoTimer = setInterval(() => {
      this.client.sendInfo();
    }, INFO_INTERVAL_MS);
  }

  private wireLogSink(): void {
    this.logger.setSink((entry) => {
      this.client.logEntry(entry);
    });
  }

  private readonly handleShutdownSignal = (): void => {
    this.logger.info('Shutdown signal received');
    void this.stop()
      .catch((error: unknown) => {
        this.logger.error('Error while stopping the agent', error);
      })
      .finally(() => {
        process.exit(0);
      });
  };
}
