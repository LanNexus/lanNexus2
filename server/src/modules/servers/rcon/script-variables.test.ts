import { expect, test } from 'bun:test';
import { buildRconScriptInput, getRconScriptVariableUsage } from './script-variables';

test('only dispatches RCON values referenced by the saved operation script', () => {
  const settings = { port: 27015, password: 'write-only-secret' };

  const portUsage = getRconScriptVariableUsage('await run(executable, { port: reconPort });');
  expect(portUsage).toEqual({ port: true, password: false });
  expect(buildRconScriptInput(portUsage, settings)).toEqual({ recon_port: 27015 });

  const passwordUsage = getRconScriptVariableUsage('await run(executable, { password: reconPassword });');
  expect(passwordUsage).toEqual({ port: false, password: true });
  expect(buildRconScriptInput(passwordUsage, settings)).toEqual({ recon_password: 'write-only-secret' });

  const noUsage = getRconScriptVariableUsage('await run(executable);');
  expect(buildRconScriptInput(noUsage, settings)).toEqual({});

  const configDownload = getRconScriptVariableUsage('await downloadServerConfig("server.cfg", "", "server.cfg", "/uploads/servers/config.cfg");');
  expect(configDownload).toEqual({ port: true, password: true });
  expect(buildRconScriptInput(configDownload, settings)).toEqual({ recon_port: 27015, recon_password: 'write-only-secret' });
});

test('RCON variable references are case-sensitive and missing settings stay unset', () => {
  expect(getRconScriptVariableUsage('ReconPort + ReconPass + reconPass')).toEqual({ port: false, password: false });
  const usage = getRconScriptVariableUsage('reconPort + reconPassword');
  expect(buildRconScriptInput(usage, undefined)).toEqual({ recon_port: null, recon_password: null });
});