import { describe, it, expect } from 'bun:test';
import {
  createAgentSchema,
  updateAgentSchema,
  registerAgentSchema,
  listAgentsSchema,
  createAgentLogSchema,
  listAgentLogsSchema,
  AGENT_STATUSES,
  AGENT_LOG_LEVELS,
} from './agents.validation';

const validAgent = { name: 'Test Agent', os: 'Windows', ip: '192.168.1.1' };

describe('createAgentSchema', () => {
  it('accepts a valid payload with required fields', () => {
    const result = createAgentSchema.safeParse(validAgent);
    expect(result.success).toBe(true);
  });

  it('defaults status to "offline" when omitted', () => {
    const result = createAgentSchema.safeParse(validAgent);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.status).toBe('offline');
    }
  });

  it('accepts an explicit valid status', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, status: 'online' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.status).toBe('online');
    }
  });

  it('rejects an invalid status', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, status: 'bogus' });
    expect(result.success).toBe(false);
  });

  it('allows omitting version', () => {
    const result = createAgentSchema.safeParse(validAgent);
    expect(result.success).toBe(true);
  });

  it('allows version to be null', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, version: null });
    expect(result.success).toBe(true);
  });

  it('rejects an empty version string', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, version: '' });
    expect(result.success).toBe(false);
  });

  it('rejects version longer than 50 characters', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, version: 'a'.repeat(51) });
    expect(result.success).toBe(false);
  });

  it('rejects a payload missing name', () => {
    const result = createAgentSchema.safeParse({ os: 'Windows', ip: '192.168.1.1' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty name', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, name: '' });
    expect(result.success).toBe(false);
  });

  it('rejects name longer than 255 characters', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, name: 'a'.repeat(256) });
    expect(result.success).toBe(false);
  });

  it('rejects a payload missing os', () => {
    const result = createAgentSchema.safeParse({ name: 'Test Agent', ip: '192.168.1.1' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty os', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, os: '' });
    expect(result.success).toBe(false);
  });

  it('rejects os longer than 100 characters', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, os: 'a'.repeat(101) });
    expect(result.success).toBe(false);
  });

  it('rejects a payload missing ip', () => {
    const result = createAgentSchema.safeParse({ name: 'Test Agent', os: 'Windows' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty ip', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, ip: '' });
    expect(result.success).toBe(false);
  });

  it('rejects ip longer than 255 characters', () => {
    const result = createAgentSchema.safeParse({ ...validAgent, ip: 'a'.repeat(256) });
    expect(result.success).toBe(false);
  });
});

describe('updateAgentSchema', () => {
  it('accepts a partial payload', () => {
    const result = updateAgentSchema.safeParse({ os: 'Linux' });
    expect(result.success).toBe(true);
  });

  it('accepts a single-field payload', () => {
    const result = updateAgentSchema.safeParse({ status: 'online' });
    expect(result.success).toBe(true);
  });

  it('rejects an empty object', () => {
    const result = updateAgentSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it('rejects an invalid status', () => {
    const result = updateAgentSchema.safeParse({ status: 'bogus' });
    expect(result.success).toBe(false);
  });

  it('allows version to be null', () => {
    const result = updateAgentSchema.safeParse({ version: null });
    expect(result.success).toBe(true);
  });

  it('does not default status when omitted', () => {
    const result = updateAgentSchema.safeParse({ os: 'Linux' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.status).toBeUndefined();
    }
  });
});

describe('listAgentsSchema', () => {
  it('coerces string page and perPage to numbers', () => {
    const result = listAgentsSchema.safeParse({ page: '2', perPage: '25' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.page).toBe(2);
      expect(result.data.perPage).toBe(25);
    }
  });

  it('accepts omitted pagination params', () => {
    const result = listAgentsSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.page).toBeUndefined();
      expect(result.data.perPage).toBeUndefined();
    }
  });

  it('rejects non-positive page', () => {
    const result = listAgentsSchema.safeParse({ page: '0' });
    expect(result.success).toBe(false);
  });

  it('rejects non-integer page', () => {
    const result = listAgentsSchema.safeParse({ page: '1.5' });
    expect(result.success).toBe(false);
  });

  it('rejects perPage over 100', () => {
    const result = listAgentsSchema.safeParse({ perPage: '101' });
    expect(result.success).toBe(false);
  });

  it('accepts perPage of exactly 100', () => {
    const result = listAgentsSchema.safeParse({ perPage: '100' });
    expect(result.success).toBe(true);
  });

  it('rejects an invalid status', () => {
    const result = listAgentsSchema.safeParse({ status: 'bogus' });
    expect(result.success).toBe(false);
  });

  it('accepts a valid status', () => {
    const result = listAgentsSchema.safeParse({ status: 'online' });
    expect(result.success).toBe(true);
  });

  it('allows optional search', () => {
    const result = listAgentsSchema.safeParse({ search: 'media' });
    expect(result.success).toBe(true);
  });

  it('rejects search longer than 255 characters', () => {
    const result = listAgentsSchema.safeParse({ search: 'a'.repeat(256) });
    expect(result.success).toBe(false);
  });
});

describe('createAgentLogSchema', () => {
  it('accepts a valid log', () => {
    const result = createAgentLogSchema.safeParse({ level: 'warn', message: 'Disk almost full' });
    expect(result.success).toBe(true);
  });

  it('defaults level to "info" when omitted', () => {
    const result = createAgentLogSchema.safeParse({ message: 'Agent started' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.level).toBe('info');
    }
  });

  it('accepts an explicit valid level', () => {
    const result = createAgentLogSchema.safeParse({ level: 'error', message: 'Crash' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.level).toBe('error');
    }
  });

  it('rejects a missing message', () => {
    const result = createAgentLogSchema.safeParse({ level: 'info' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty message', () => {
    const result = createAgentLogSchema.safeParse({ message: '' });
    expect(result.success).toBe(false);
  });

  it('rejects message longer than 10000 characters', () => {
    const result = createAgentLogSchema.safeParse({ message: 'a'.repeat(10_001) });
    expect(result.success).toBe(false);
  });

  it('rejects an invalid level', () => {
    const result = createAgentLogSchema.safeParse({ level: 'fatal', message: 'Crash' });
    expect(result.success).toBe(false);
  });
});

describe('listAgentLogsSchema', () => {
  it('coerces string page and perPage to numbers', () => {
    const result = listAgentLogsSchema.safeParse({ page: '3', perPage: '50' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.page).toBe(3);
      expect(result.data.perPage).toBe(50);
    }
  });

  it('accepts omitted params', () => {
    const result = listAgentLogsSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.page).toBeUndefined();
      expect(result.data.perPage).toBeUndefined();
      expect(result.data.level).toBeUndefined();
    }
  });

  it('applies the perPage maximum of 100', () => {
    const tooLarge = listAgentLogsSchema.safeParse({ perPage: '101' });
    expect(tooLarge.success).toBe(false);

    const atMax = listAgentLogsSchema.safeParse({ perPage: '100' });
    expect(atMax.success).toBe(true);
  });

  it('rejects non-positive page', () => {
    const result = listAgentLogsSchema.safeParse({ page: '0' });
    expect(result.success).toBe(false);
  });

  it('validates the level enum', () => {
    const valid = listAgentLogsSchema.safeParse({ level: 'debug' });
    expect(valid.success).toBe(true);

    const invalid = listAgentLogsSchema.safeParse({ level: 'fatal' });
    expect(invalid.success).toBe(false);
  });
});

describe('registerAgentSchema', () => {
  it('accepts a valid payload with required fields', () => {
    const result = registerAgentSchema.safeParse({
      name: 'Living Room PC',
      os: 'windows',
      ip: '192.168.1.50',
    });
    expect(result.success).toBe(true);
  });

  it('accepts optional hostname, apiPort, and version', () => {
    const result = registerAgentSchema.safeParse({
      name: 'Living Room PC',
      os: 'windows',
      hostname: 'living-room',
      ip: '192.168.1.50',
      apiPort: 3001,
      version: '1.0.0',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.hostname).toBe('living-room');
      expect(result.data.apiPort).toBe(3001);
      expect(result.data.version).toBe('1.0.0');
    }
  });

  it('accepts an IPv4 address', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', ip: '10.0.0.5' });
    expect(result.success).toBe(true);
  });

  it('accepts an IPv6 address', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', ip: '2001:db8::1' });
    expect(result.success).toBe(true);
  });

  it('rejects a hostname', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', ip: 'agent.local' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty ip string', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', ip: '' });
    expect(result.success).toBe(false);
  });

  it('rejects an invalid ip address', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', ip: '999.999.999.999' });
    expect(result.success).toBe(false);
  });

  it('requires name', () => {
    const result = registerAgentSchema.safeParse({ os: 'linux', ip: '192.168.1.1' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty name', () => {
    const result = registerAgentSchema.safeParse({ name: '', os: 'linux', ip: '192.168.1.1' });
    expect(result.success).toBe(false);
  });

  it('requires os', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', ip: '192.168.1.1' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty os', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: '', ip: '192.168.1.1' });
    expect(result.success).toBe(false);
  });

  it('coerces a string apiPort to a number', () => {
    const result = registerAgentSchema.safeParse({
      name: 'Agent',
      os: 'linux',
      ip: '192.168.1.1',
      apiPort: '3001',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.apiPort).toBe(3001);
    }
  });

  it('accepts apiPort 1 and 65535', () => {
    expect(registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', apiPort: 1 }).success).toBe(true);
    expect(registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', apiPort: 65535 }).success).toBe(true);
  });

  it('rejects apiPort below 1', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', apiPort: 0 });
    expect(result.success).toBe(false);
  });

  it('rejects apiPort above 65535', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', apiPort: 65536 });
    expect(result.success).toBe(false);
  });

  it('rejects a non-integer apiPort', () => {
    const result = registerAgentSchema.safeParse({ name: 'Agent', os: 'linux', apiPort: 3001.5 });
    expect(result.success).toBe(false);
  });
});

describe('schema constants', () => {
  it('exposes the expected agent statuses', () => {
    expect([...AGENT_STATUSES]).toEqual(['online', 'offline']);
  });

  it('exposes the expected agent log levels', () => {
    expect([...AGENT_LOG_LEVELS]).toEqual(['debug', 'info', 'warn', 'error']);
  });
});
