import { expect, test } from 'bun:test';

// Real database imports stay isolated from other suites' module mocks and user data.
if (process.env.AGENT_COMMAND_TEST_CHILD !== '1') {
  test('authenticated lifecycle command routing', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, AGENT_COMMAND_TEST_CHILD: '1', DATABASE_PATH: ':memory:', NODE_ENV: 'test' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ code, output: code === 0 ? '' : stdout + stderr }).toEqual({ code: 0, output: '' });
  }, 15_000);
} else {
  const { db } = await import('@/db/client');
  const { agents } = await import('@/db/schema');
  const { eq } = await import('drizzle-orm');
  const { WebSocket } = await import('ws');
  const { deliverAgentCommand, registerCommandSocket, unregisterCommandSocket,
    setCommandCapabilities, handleCommandAck } = await import('./agent-commands');

  test('uses newest capable current-token socket and binds acknowledgment to that socket', async () => {
    const [agent] = await db.insert(agents).values({ name: 'command-test', os: 'linux', ip: '127.0.0.1', token: 'hash' }).returning();
    if (!agent) throw new Error('Missing agent');
    type Wire = { payload: { commandId: string; agentId: number; input: Record<string, unknown> } };
    function socketFixture() {
      const sent: Wire[] = [];
      const socket = {
        readyState: WebSocket.OPEN,
        send(message: string) { sent.push(JSON.parse(message)); },
      } as unknown as InstanceType<typeof WebSocket>;
      registerCommandSocket(socket, agent!.id, 'hash');
      return { socket, sent };
    }
    const older = socketFixture();
    const newer = socketFixture();
    const incapable = socketFixture();
    setCommandCapabilities(older.socket, { capabilities: ['lifecycle:v1'] });
    setCommandCapabilities(newer.socket, { capabilities: ['lifecycle:v1'] });
    const input = { game_server_id: 42, play_script: 'example', recon_port: 27015, recon_password: 'test-rcon-password' };
    const delivery = deliverAgentCommand(agent.id, 42, 'start', input);
    for (let i = 0; i < 100 && newer.sent.length === 0; i++) await Bun.sleep(1);
    expect(older.sent).toHaveLength(0);
    expect(newer.sent).toHaveLength(1);
    expect(incapable.sent).toHaveLength(0);
    expect(newer.sent[0]?.payload.input).toMatchObject({ recon_port: 27015, recon_password: 'test-rcon-password' });
    const validAck = { version: 1, commandId: newer.sent[0]!.payload.commandId, agentId: agent.id, accepted: true };
    let settled = false;
    void delivery.then(() => { settled = true; });
    handleCommandAck(older.socket, validAck);
    handleCommandAck(newer.socket, { ...validAck, agentId: agent.id + 1 });
    await Bun.sleep(5);
    expect(settled).toBe(false);
    handleCommandAck(newer.socket, validAck);
    expect(await delivery).toEqual({ status: 'accepted' });

    const ambiguous = deliverAgentCommand(agent.id, 42, 'start', input, 1000);
    expect(await ambiguous).toEqual({ status: 'ambiguous' });
    expect(older.sent).toHaveLength(0);
    expect(newer.sent).toHaveLength(2);

    const stop = { game_server_id: 42 };
    const completionCommandId = crypto.randomUUID();
    expect(await deliverAgentCommand(agent.id, 42, 'stop', stop, 1000, completionCommandId))
      .toEqual({ status: 'unavailable', reason: 'MISSING_COMPLETION_CAPABILITY' });
    expect(newer.sent).toHaveLength(2);

    await db.update(agents).set({ token: 'rotated' }).where(eq(agents.id, agent.id));
    expect(await deliverAgentCommand(agent.id, 42, 'start', input)).toEqual({ status: 'unavailable', reason: 'NO_OPEN_AUTHENTICATED_SOCKET' });
    expect(newer.sent).toHaveLength(2);
    await db.delete(agents).where(eq(agents.id, agent.id));
    expect(await deliverAgentCommand(agent.id, 42, 'start', input)).toEqual({ status: 'unavailable', reason: 'MISSING_IDENTITY' });
    for (const fixture of [older, newer, incapable]) unregisterCommandSocket(fixture.socket);
  });
}
