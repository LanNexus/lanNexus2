import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfigValueGetter } from './script-config';
import { createFileRuntime, resolveScriptPath } from './script-runtime';

let temporaryDirectory: string | undefined;

async function downloadConfig(
  runtime: ReturnType<typeof createFileRuntime>,
  controller: string,
  destinationPath: string,
) {
  await runtime.downloadServerConfig(
    'server.cfg',
    destinationPath,
    'server.cfg',
    `${controller}/uploads/servers/config.cfg`,
  );
}

afterEach(async () => {
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = undefined;
});

describe('server config destination', () => {
  test('downloads to %USERPROFILE% beneath the agent profile on Windows', async () => {
    if (process.platform !== 'win32') return;
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'lannexus-config-'));
    const installRoot = join(temporaryDirectory, 'install');
    const userProfile = join(temporaryDirectory, 'profile');
    await mkdir(installRoot);
    await mkdir(userProfile);

    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('server config') });
    try {
      const controller = server.url.origin;
      const runtime = createFileRuntime(installRoot, controller, userProfile);
      await downloadConfig(runtime, controller, '%userprofile%\\Documents\\Battlefield 2\\ServerConfigs');

      expect(await Bun.file(join(userProfile, 'Documents', 'Battlefield 2', 'ServerConfigs', 'server.cfg')).text())
        .toBe('server config');
    } finally {
      server.stop(true);
    }
  });

  test('keeps relative destinations inside the server install directory', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'lannexus-config-'));
    const installRoot = join(temporaryDirectory, 'install');
    await mkdir(installRoot);

    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('server config') });
    try {
      const controller = server.url.origin;
      const runtime = createFileRuntime(installRoot, controller);
      await downloadConfig(runtime, controller, 'ServerConfigs');

      expect(await Bun.file(join(installRoot, 'ServerConfigs', 'server.cfg')).text()).toBe('server config');
    } finally {
      server.stop(true);
    }
  });

  test('interpolates reserved runtime values only, across streamed chunks', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'lannexus-config-'));
    const installRoot = join(temporaryDirectory, 'install');
    await mkdir(installRoot);
    const source = 'port={{port}} query={{queryPort}} ip={{ipAddress}} max={{maxPlayers}} repeat={{port}} unknown={{custom}} unset={{queryPortMissing}}';
    const split = source.indexOf('{{queryPort}}') + 6;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(source.slice(0, split)));
          controller.enqueue(new TextEncoder().encode(source.slice(split)));
          controller.close();
        },
      })),
    });
    try {
      const controller = server.url.origin;
      const runtime = createFileRuntime(installRoot, controller, undefined, {
        port: '27015', queryPort: '27016', ipAddress: '$&192.0.2.10', maxPlayers: '16',
      });
      await runtime.downloadServerConfig('server.cfg', '', 'server.cfg', `${controller}/uploads/servers/config.cfg`);

      expect(await Bun.file(join(installRoot, 'server.cfg')).text()).toBe(
        'port=27015 query=27016 ip=$&192.0.2.10 max=16 repeat=27015 unknown={{custom}} unset={{queryPortMissing}}',
      );
      expect(createConfigValueGetter({ port: 'config-value', ipAddress: 'config-ip' })('port')).toBe('config-value');
    } finally {
      server.stop(true);
    }
  });

  test('leaves built-in placeholders unchanged when their runtime values are unset', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'lannexus-config-'));
    const installRoot = join(temporaryDirectory, 'install');
    await mkdir(installRoot);
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('{{port}} {{queryPort}}') });
    try {
      const controller = server.url.origin;
      const runtime = createFileRuntime(installRoot, controller, undefined, { port: '', queryPort: undefined });
      await runtime.downloadServerConfig('server.cfg', '', 'server.cfg', `${controller}/uploads/servers/config.cfg`);
      expect(await Bun.file(join(installRoot, 'server.cfg')).text()).toBe('{{port}} {{queryPort}}');
    } finally {
      server.stop(true);
    }
  });
});

describe('find and replace file', () => {
  test.skipIf(process.platform !== 'win32')('edits the config in the agent profile', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'lannexus-config-'));
    const installRoot = join(temporaryDirectory, 'install');
    const userProfile = join(temporaryDirectory, 'profile');
    const directory = join(userProfile, 'Documents', 'Battlefield 2', 'ServerConfigs');
    await mkdir(installRoot);
    await mkdir(directory, { recursive: true });
    const file = join(directory, 'server.con');
    await Bun.write(file, 'sv.serverName "Default"\n');

    const runtime = createFileRuntime(installRoot, 'https://controller.test', userProfile);
    await runtime.findReplaceInFile(
      '%userprofile%/Documents/Battlefield 2/ServerConfigs', 'server.con', 'Default', 'Lan Nexus',
    );
    expect(await Bun.file(file).text()).toBe('sv.serverName "Lan Nexus"\n');
    await expect(runtime.findReplaceInFile('%USERPROFILE%/../outside', 'server.con', 'a', 'b'))
      .rejects.toThrow();
    const noProfile = createFileRuntime(installRoot, 'https://controller.test');
    await expect(noProfile.findReplaceInFile('%USERPROFILE%/Documents', 'server.con', 'a', 'b'))
      .rejects.toThrow('Agent USERPROFILE is unavailable or invalid');
  });

  test.skipIf(process.platform !== 'win32')('file helpers share profile paths and protect the profile root', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'lannexus-config-'));
    const installRoot = join(temporaryDirectory, 'install');
    const profile = join(temporaryDirectory, 'profile');
    await mkdir(installRoot);
    await mkdir(profile);
    const runtime = createFileRuntime(installRoot, 'https://controller.test', profile);

    await runtime.createFolder('%USERPROFILE%', 'configs');
    await runtime.createFile('%USERPROFILE%/configs', 'server.con', ['old']);
    await runtime.appendFile('%userprofile%/configs', 'server.con', [' value']);
    await runtime.copyFile('%USERPROFILE%/configs', 'server.con', 'copies', 'copy.con');
    await runtime.moveFile('copies', 'copy.con', '%USERPROFILE%/configs', 'moved.con');
    expect(await Bun.file(join(profile, 'configs', 'moved.con')).text()).toBe('old value');
    await runtime.moveFolder('%USERPROFILE%', 'configs', '%USERPROFILE%', 'renamed');
    await runtime.removeFile('%USERPROFILE%/renamed', 'server.con');
    await runtime.removeFolder('%USERPROFILE%', 'renamed');
    await expect(runtime.removeFolder('%USERPROFILE%', '')).rejects.toThrow('Cannot remove root');
    await expect(runtime.moveFolder('%USERPROFILE%', '', '%USERPROFILE%', 'other')).rejects.toThrow('Cannot move root');
    await expect(runtime.moveFile('%USERPROFILE%', '', '%USERPROFILE%', 'other')).rejects.toThrow('Cannot move root');
    await expect(runtime.moveFile('%USERPROFILE%', 'cmd.exe', '%USERPROFILE%', '')).rejects.toThrow('Cannot move root');
    await expect(runtime.createFile('%USERPROFILE%/../outside', 'file', ['bad'])).rejects.toThrow();
    expect((await resolveScriptPath(installRoot, profile, '%USERPROFILE%/Documents')).target)
      .toBe(join(profile, 'Documents'));
  });

  test('continues to edit files relative to the install directory', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'lannexus-config-'));
    const installRoot = join(temporaryDirectory, 'install');
    await mkdir(join(installRoot, 'configs'), { recursive: true });
    const file = join(installRoot, 'configs', 'server.con');
    await Bun.write(file, 'old old');
    const runtime = createFileRuntime(installRoot, 'https://controller.test');

    await runtime.findReplaceInFile('configs', 'server.con', 'old', 'new');
    expect(await Bun.file(file).text()).toBe('new new');
    await expect(runtime.findReplaceInFile('../outside', 'server.con', 'a', 'b')).rejects.toThrow();
  });
});
