import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { generateHeadlessCode } from '../src/blocky/workspace';
import { haloPlayerWorkspace } from './halo-player-workspace';

test('player workspace generates exact metadata and signed profile before launching', async () => {
  const code = generateHeadlessCode(haloPlayerWorkspace());
  const files = new Map<string, Buffer>();
  const calls: string[] = [];
  const execute = new Function('username', 'installPath', 'executable', 'toUtf16LE', 'createFolder', 'createHexFile', 'run',
    `return (async () => { ${code} })();`);
  const createFile = async (path: string, name: string, size: number, sections: { address: string; data: string }[]) => {
    const bytes = Buffer.alloc(size);
    for (const section of sections) Buffer.from(section.data, 'hex').copy(bytes, Number(section.address));
    files.set(`${path}/${name}`, bytes);
  };
  await execute('Alice', '/install', 'game', (text: string) => Buffer.from(text, 'utf16le').toString('hex'),
    async () => calls.push('folder'), createFile, async () => calls.push('run'));
  const [metadata] = [...files.entries()].filter(([name]) => name.endsWith('/SaveMeta.xbx'));
  const [profile] = [...files.entries()].filter(([name]) => name.endsWith('/blam.sav'));
  expect(metadata?.[1]).toEqual(Buffer.from('Alice', 'utf16le'));
  const expected = Buffer.alloc(512);
  Buffer.from('Alice', 'utf16le').copy(expected);
  expected.writeInt16LE(-1, 24);
  expected[42] = 3;
  createHash('sha1').update(Buffer.from('halo-linux content signature\0', 'ascii')).update(expected.subarray(0, 48)).digest().copy(expected, 48);
  expect(profile?.[1]).toEqual(expected);
  expect(calls).toEqual(['folder', 'run']);
  const invalidFiles = new Map(files);
  await expect(execute('0123456789ab', '/install', 'game', () => '', async () => calls.push('bad'), createFile, async () => calls.push('bad'))).rejects.toThrow('Text length');
  expect(files).toEqual(invalidFiles);
  expect(calls).toEqual(['folder', 'run']);
});

test('variant workspace generates the signed Slayer profile', async () => {
  const code = generateHeadlessCode(haloPlayerWorkspace('variant'));
  const files = new Map<string, Buffer>();
  const execute = new Function('username', 'installPath', 'executable', 'toUtf16LE', 'createFolder', 'createHexFile', 'run',
    `return (async () => { ${code} })();`);
  await execute('Alice', '/install', 'game', (text: string) => Buffer.from(text, 'utf16le').toString('hex'),
    async () => {}, async (path: string, name: string, size: number, sections: { address: string; data: string }[]) => {
      const bytes = Buffer.alloc(size);
      for (const section of sections) Buffer.from(section.data, 'hex').copy(bytes, Number(section.address));
      files.set(`${path}/${name}`, bytes);
    }, async () => {});
  const [profile] = [...files.entries()].filter(([name]) => name.endsWith('/blam.lst'));
  const expected = Buffer.alloc(512);
  Buffer.from('Alice', 'utf16le').copy(expected);
  expected.writeInt32LE(2, 24);
  expected.writeUInt32LE(3, 32);
  expected.writeInt32LE(300, 52);
  expected.writeFloatLE(1, 60);
  expected.writeInt32LE(15, 64);
  expected.writeInt32LE(2, 72);
  expected.writeUInt16LE(1, 100);
  createHash('sha1').update(Buffer.from('halo-linux content signature\0', 'ascii')).update(expected.subarray(0, 104)).digest().copy(expected, 104);
  expect(profile?.[1]).toEqual(expected);
});

test.each(['Alice', 'A\u{1f680}B', '01234567890'])('both layouts use the reference directory and metadata for %s', async (displayName) => {
  let hash = 1469598103934665603n;
  for (let index = 0; index < displayName.length; index++) {
    hash ^= BigInt(displayName.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  const directory = (hash & 0xffffffffffffn).toString(16).toUpperCase().padStart(12, '0');
  for (const profileType of ['player', 'variant'] as const) {
    const files = new Map<string, Buffer>();
    const execute = new Function('username', 'installPath', 'executable', 'toUtf16LE', 'createFolder', 'createHexFile', 'run',
      `return (async () => { ${generateHeadlessCode(haloPlayerWorkspace(profileType))} })();`);
    await execute(displayName, '/install', 'game', (text: string) => Buffer.from(text, 'utf16le').toString('hex'),
      async () => {}, async (path: string, name: string, size: number, sections: { address: string; data: string }[]) => {
        const bytes = Buffer.alloc(size);
        for (const section of sections) Buffer.from(section.data, 'hex').copy(bytes, Number(section.address));
        files.set(`${path}/${name}`, bytes);
      }, async () => {});
    const folder = `/install/u/UDATA/${directory}`;
    expect(files.get(`${folder}/SaveMeta.xbx`)).toEqual(Buffer.from(displayName, 'utf16le'));
    const profile = files.get(`${folder}/${profileType === 'player' ? 'blam.sav' : 'blam.lst'}`);
    expect(profile).toHaveLength(512);
    const dataSize = profileType === 'player' ? 48 : 104;
    const expectedSignature = createHash('sha1').update(Buffer.from('halo-linux content signature\0', 'ascii')).update(profile!.subarray(0, dataSize)).digest();
    expect(profile!.subarray(dataSize, dataSize + 20)).toEqual(expectedSignature);
  }
});