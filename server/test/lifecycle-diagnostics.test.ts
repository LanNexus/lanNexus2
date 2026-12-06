import { expect, spyOn, test } from 'bun:test';

// Keep real database/module state independent of suites which replace server modules.
if (process.env.LIFECYCLE_DIAGNOSTICS_CHILD !== '1') {
  test('lifecycle diagnostics preserve delivery and rollback semantics', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LIFECYCLE_DIAGNOSTICS_CHILD: '1', DATABASE_PATH: ':memory:',
        NODE_ENV: 'test', LOG_LEVEL: 'debug', AGENT_HTTP_TIMEOUT_MS: '1000' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ code, output: code === 0 ? '' : stdout + stderr }).toEqual({ code: 0, output: '' });
  }, 15_000);
} else {
  const { db } = await import('../src/db/client');
  const { agents, games, servers } = await import('../src/db/schema');
  const { eq } = await import('drizzle-orm');
  const { WebSocket } = await import('ws');
  const { safeLifecycleRejectionCode, triggerAgentAction } = await import('../src/modules/servers/agent-trigger');
  const { registerCommandSocket, unregisterCommandSocket, setCommandCapabilities,
    handleCommandAck } = await import('../src/ws/agent-commands');

  test('missing capability sends nothing; rejection resets but ambiguous delivery retains optimistic state without leaking payloads', async () => {
    const [agent] = await db.insert(agents).values({ name: 'diagnostic-agent', os: 'linux',
      ip: '127.0.0.1', token: 'private-token-marker', status: 'online' }).returning();
    const gameId = crypto.randomUUID();
    await db.insert(games).values({ id: gameId, name: 'diagnostic-game', type: 'Game' });
    if (!agent) throw new Error('Missing agent fixture');
    const [server] = await db.insert(servers).values({ name: 'diagnostic-server', gameId,
      agentId: agent.id, status: 'starting', isInstalled: true }).returning();
    if (!server) throw new Error('Missing server fixture');
    const logs: string[] = [];
    const warning = spyOn(console, 'warn').mockImplementation((message: unknown) => { logs.push(String(message)); });
    const sent: Array<{ payload: { commandId: string } }> = [];
    const socket = { readyState: WebSocket.OPEN,
      send(message: string) { sent.push(JSON.parse(message)); } } as unknown as InstanceType<typeof WebSocket>;
    registerCommandSocket(socket, agent.id, agent.token!);
    const options = { serverId: server.id, operation: 'start' as const, previousStatus: 'stopped' };
    const payload = { game_server_id: server.id, play_script: 'private-script-marker',
      server_config: { password: 'private-config-marker' } };
    const trigger = () => triggerAgentAction(agent, `/game-servers/${server.id}/start`, payload, options);
    const row = () => db.select().from(servers).where(eq(servers.id, server.id)).get();
    try {
      await trigger();
      expect(sent).toHaveLength(0);
      expect(row()?.status).toBe('stopped');
      expect(logs.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
        message: 'Lifecycle command unavailable', agentId: agent.id, serverId: server.id,
        operation: 'start', reason: 'MISSING_LIFECYCLE_CAPABILITY',
      }));

      setCommandCapabilities(socket, { capabilities: ['lifecycle:v1'] });
      await db.update(servers).set({ status: 'starting' }).where(eq(servers.id, server.id));
      const rejected = trigger();
      for (let i = 0; i < 100 && sent.length === 0; i++) await Bun.sleep(5);
      expect(sent).toHaveLength(1);
      handleCommandAck(socket, { version: 1, commandId: sent[0]!.payload.commandId,
        agentId: agent.id, accepted: false, code: 'private-rejection-marker', message: 'private-message-marker' });
      expect(await rejected).toMatchObject({ status: 'rejected', code: 'UNKNOWN_REJECTION' });
      expect(safeLifecycleRejectionCode('BUSY')).toBe('BUSY');
      expect(safeLifecycleRejectionCode('private-rejection-marker')).toBe('UNKNOWN_REJECTION');
      expect(row()?.status).toBe('stopped');
      expect(logs.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
        message: 'Lifecycle command rejected', code: 'UNKNOWN_REJECTION',
      }));

      await db.update(servers).set({ status: 'starting' }).where(eq(servers.id, server.id));
      await trigger(); // No acknowledgment: delivery may already have started execution.
      expect(sent).toHaveLength(2);
      expect(row()?.status).toBe('starting');
      expect(db.select().from(agents).where(eq(agents.id, agent.id)).get()?.status).toBe('online');
      expect(logs.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
        message: 'Lifecycle command acknowledgment ambiguous; execution may have started; no reset or retry',
      }));
      for (const secret of ['private-token-marker', 'private-script-marker', 'private-config-marker',
        'private-rejection-marker', 'private-message-marker']) expect(logs.join('\n')).not.toContain(secret);
    } finally {
      warning.mockRestore();
      unregisterCommandSocket(socket);
      await db.delete(games).where(eq(games.id, gameId));
      await db.delete(agents).where(eq(agents.id, agent.id));
    }
  });
}
