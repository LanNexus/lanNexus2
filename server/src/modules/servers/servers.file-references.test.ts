import { describe, expect, it } from 'bun:test';
import { generateHeadlessCode } from '@/modules/mcp/blockly-compiler';
import { fileReferencesSchema, remapBlocklyReferences } from './servers.file-references';

const workspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: { type: 'download_library_file', fields: { LIBRARY_FILE_ID: '7' } } } }] } };
const source = { serverLibraryFiles: [{ id: 7, name: 'Package', originalFilename: 'package.zip' }] };
const destination = { serverLibraryFiles: [{ id: 42, name: 'Package', originalFilename: 'package.zip' }] };

describe('portable Blockly references', () => {
  it('remaps a generated script and workspace together', () => {
    const script = generateHeadlessCode(workspace, source, 'install');
    const result = remapBlocklyReferences('install', script, workspace, source, destination, new Map([['7', '42']]));
    expect(result.review).toBe(false);
    expect(result.script).toContain('downloadLibraryFile("42"');
    expect(JSON.stringify(result.workspace)).toContain('"LIBRARY_FILE_ID":"42"');
    expect(JSON.stringify(workspace)).toContain('"LIBRARY_FILE_ID":"7"');
  });

  it('preserves custom scripts and unresolved references for review', () => {
    const custom = 'custom code';
    expect(remapBlocklyReferences('install', custom, workspace, source, destination, new Map([['7', '42']]))).toEqual({ script: custom, workspace, review: true });
    const script = generateHeadlessCode(workspace, source, 'install');
    expect(remapBlocklyReferences('install', script, workspace, source, destination, new Map())).toEqual({ script, workspace, review: true });
  });

  it('uses the reused library entry filename rather than imported metadata', () => {
    const reused = { serverLibraryFiles: [{ id: 42, name: 'Existing package', originalFilename: 'existing.zip' }] };
    const script = generateHeadlessCode(workspace, source, 'install');
    const result = remapBlocklyReferences('install', script, workspace, source, reused, new Map([['7', '42']]));
    expect(result.review).toBe(false);
    expect(result.script).toBe(generateHeadlessCode(result.workspace!, reused, 'install'));
    expect(result.script).toContain('existing.zip');
  });

  it('rejects duplicate source identifiers', () => {
    expect(fileReferencesSchema.safeParse({ version: 1, configs: [], libraryFiles: [{ sourceId: 7, entry: 'a' }, { sourceId: 7, entry: 'b' }] }).success).toBe(false);
  });

  it('accepts legacy mappings and validates unique server config file references', () => {
    expect(fileReferencesSchema.safeParse({ version: 1, libraryFiles: [], configs: [] }).success).toBe(true);
    const reference = { key: 'tools', sourceId: 7, sourceUrl: 'http://source.example/api/v1/library-files/7/download', entry: 'library-files/tools.zip' };
    expect(fileReferencesSchema.safeParse({ version: 1, libraryFiles: [{ sourceId: 7, entry: reference.entry }], configs: [], serverConfigLibraryFiles: [reference] }).success).toBe(true);
    expect(fileReferencesSchema.safeParse({ version: 1, libraryFiles: [{ sourceId: 7, entry: reference.entry }], configs: [], serverConfigLibraryFiles: [reference, reference] }).success).toBe(false);
  });

  it('flags code-only downloads for manual review', () => {
    for (const state of [null, {}]) {
      expect(remapBlocklyReferences('play', 'await downloadServerConfig("old");', state, {}, {}, new Map()).review).toBe(true);
    }
  });

  it('does not guess between duplicate config names', () => {
    const configWorkspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: { type: 'download_server_config', fields: { CONFIG_NAME: 'server.cfg' } } } }] } };
    const oldContext = { serverConfigs: [{ name: 'server.cfg', url: '/old' }, { name: 'server.cfg', url: '/missing' }] };
    const newContext = { serverConfigs: [{ name: 'server.cfg', url: '/new' }] };
    const script = generateHeadlessCode(configWorkspace, oldContext, 'play');
    expect(remapBlocklyReferences('play', script, configWorkspace, oldContext, newContext, new Map())).toEqual({ script, workspace: configWorkspace, review: true });
  });
});