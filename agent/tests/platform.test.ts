import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadState, saveState } from '../src/config';
import { protectDataDirectory } from '../src/core/platform';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), 'agent-acl-'));
  roots.push(root);
  return root;
}

describe.skipIf(process.platform !== 'win32')('Windows data directory permissions', () => {
  it('uses a bounded number of ACL processes and none when saving identity again', () => {
    const root = temporary();
    for (let index = 0; index < 30; index++) {
      const directory = join(root, 'instances', `server-${index}`);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'server.dat'), 'installed');
    }
    const spawn = spyOn(childProcess, 'spawnSync');
    try {
      protectDataDirectory(root);
      expect(spawn).toHaveBeenCalledTimes(4);
      spawn.mockClear();
      const state = { serverUrl: 'http://localhost:3000', token: 'test-token', agentId: 7, name: 'Test agent' };
      saveState(root, state);
      saveState(root, { ...state, agentId: 8 });
      expect(loadState(root)).toEqual({ ...state, agentId: 8 });
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });

  it('repairs existing broad permissions and protects newly saved identity through inheritance', () => {
    const root = temporary();
    const existing = join(root, 'instances', 'server');
    mkdirSync(existing, { recursive: true });
    const file = join(existing, 'server.dat');
    writeFileSync(file, 'installed');
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    if (!systemRoot) throw new Error('Windows SystemRoot is required');
    const grant = childProcess.spawnSync(join(systemRoot, 'System32', 'icacls.exe'),
      [existing, '/grant', '*S-1-1-0:(OI)(CI)R', '/inheritance:d'], { encoding: 'utf8', windowsHide: true });
    expect(grant.status).toBe(0);

    protectDataDirectory(root);
    saveState(root, { serverUrl: 'http://localhost:3000', token: 'test-token', agentId: 7, name: 'Test agent' });
    const script = `
      $ErrorActionPreference = 'Stop'
      $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      foreach ($path in @(${[root, existing, file, join(root, 'agent.json')].map(path => `'${path.replaceAll("'", "''")}'`).join(',')})) {
        $acl = Get-Acl -LiteralPath $path
        if ($acl.Access.Count -eq 0) { throw "Missing access rules: $path" }
        foreach ($rule in $acl.Access) {
          if ($rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $sid -or
              $rule.AccessControlType -ne 'Allow' -or
              $rule.FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl) {
            throw "Unexpected access rule: $path"
          }
        }
        if ($path -ne '${root.replaceAll("'", "''")}' -and $acl.AreAccessRulesProtected) {
          throw "Child is not inheriting: $path"
        }
      }
    `;
    const checked = childProcess.spawnSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true });
    expect(checked.stderr).toBe('');
    expect(checked.status).toBe(0);
  });

  it('secures a replacement directory instead of trusting a cached path', () => {
    const parent = temporary();
    const root = join(parent, 'data');
    protectDataDirectory(root);
    renameSync(root, join(parent, 'old-data'));
    mkdirSync(root);
    const spawn = spyOn(childProcess, 'spawnSync');
    try {
      protectDataDirectory(root);
      expect(spawn).toHaveBeenCalledTimes(3);
    } finally {
      spawn.mockRestore();
    }
  });

  it('rejects junctions before applying permissions to their targets', () => {
    const root = temporary();
    const target = temporary();
    symlinkSync(target, join(root, 'linked'), 'junction');
    const spawn = spyOn(childProcess, 'spawnSync');
    try {
      expect(() => protectDataDirectory(root)).toThrow('Reparse paths');
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });
});
