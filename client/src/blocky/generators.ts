/**
 * JavaScript code generators for the Blocky catalog.
 *
 * A single shared base generator is used (Blockly v13 does not expose
 * Blockly.JavaScript on the ESM build). Statement blocks return a string;
 * value blocks return a [code, order] tuple.
 */
import * as Blockly from 'blockly';
import { BLOCK_TYPES } from './blocks';
import {
  compileTextLiteral,
  escapeIdentifier,
  escapeTemplateText,
  mergeAsTemplateLiteral,
  toTemplateSegment,
} from './text';
import { findServerConfig } from './variables';

export const ORDER = {
  ATOMIC: 0,
  FUNCTION_CALL: 2,
  ADDITION: 6.2,
  ASSIGNMENT: 16,
  NONE: 99,
} as const;

/** Shared generator singleton. */
export const jsGenerator: Blockly.CodeGenerator = new Blockly.Generator('BlockyScript');

jsGenerator.INDENT = '  ';
// Blockly's default scrub_ is a no-op, which would silently drop every block
// after the first in a statement stack. Chain the next block's code instead.
jsGenerator.scrub_ = (block: Blockly.Block, code: string, optThisOnly?: boolean): string => {
  const next = block.getNextBlock();
  if (!next || optThisOnly) return code;
  const nextCode = jsGenerator.blockToCode(next);
  return code + '\n' + (Array.isArray(nextCode) ? nextCode[0] : nextCode);
};

// ── Helpers ───────────────────────────────────────────────────────────

function valueCode(block: Blockly.Block, generator: Blockly.CodeGenerator, inputName: string): string {
  // Fall back to an empty string literal so unconnected inputs still produce
  // valid JavaScript.
  return generator.valueToCode(block, inputName, ORDER.ATOMIC) || '""';
}

function fieldValue(block: Blockly.Block, name: string): string {
  return String(block.getFieldValue(name) ?? '');
}

/** Variable blocks whose code is a bare runtime identifier. */
const LINE_VARIABLE_TYPES = new Set<string>([
  BLOCK_TYPES.GAMEEXE_VARIABLE,
  BLOCK_TYPES.USERNAME_VARIABLE,
  BLOCK_TYPES.PORT_VARIABLE,
  BLOCK_TYPES.MAXPLAYERS_VARIABLE,
  BLOCK_TYPES.IP_VARIABLE,
  BLOCK_TYPES.GAMEID_VARIABLE,
  BLOCK_TYPES.GAMENAME_VARIABLE,
  BLOCK_TYPES.INSTALLPATH_VARIABLE,
  BLOCK_TYPES.GAMETYPE_VARIABLE,
  BLOCK_TYPES.GAMEKEY_VARIABLE,
  BLOCK_TYPES.QUERYPORT_VARIABLE,
]);

// ── Generators ────────────────────────────────────────────────────────

function generateStart(): string {
  return '';
}

function generateRun(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const gameExe = valueCode(block, generator, 'gameEXE');
  const pairs: Array<{ key: string; value: string; equals: boolean }> = [];
  let child = block.getInputTargetBlock('launchParams');
  while (child) {
    if (!child.isInsertionMarker()) {
      pairs.push({
        key: fieldValue(child, 'KEY') || 'key',
        value: valueCode(child, generator, 'VALUE_INPUT'),
        equals: child.type === BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR,
      });
    }
    child = child.getNextBlock();
  }
  if (pairs.some((pair) => pair.equals)) {
    // Raw form: a single template literal with each value interpolated, e.g.
    // `sv_maxplayers=${port}`. Values may themselves be template literals.
    const raw = pairs
      .map((pair) => `${escapeTemplateText(pair.key)}=\${${pair.value}}`)
      .join(' ');
    return `await run(${gameExe}, \`${raw}\`);`;
  }
  if (pairs.length > 0) {
    const obj = pairs.map((pair) => `${JSON.stringify(pair.key)}: ${pair.value}`).join(', ');
    return `await run(${gameExe}, { ${obj} });`;
  }
  return `await run(${gameExe});`;
}

function generateRunCommand(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const command = valueCode(block, generator, 'COMMAND');
  const cwd = valueCode(block, generator, 'CWD');
  return `await runCommand(${command}, ${cwd}, { newWindow: true, detached: true });`;
}

function collectLines(block: Blockly.Block, generator: Blockly.CodeGenerator): string[] {
  const lines: string[] = [];
  let line = block.getInputTargetBlock('LINES');
  while (line) {
    if (!line.isInsertionMarker()) {
      lines.push(valueCode(line, generator, 'VALUE_INPUT'));
    }
    line = line.getNextBlock();
  }
  return lines;
}

function generateCreateFile(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const path = valueCode(block, generator, 'PATH');
  const name = valueCode(block, generator, 'NAME');
  const lines = collectLines(block, generator);
  return `await createFile(${path}, ${name}, [${lines.join(', ')}]);`;
}

function generateAppendFile(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const path = valueCode(block, generator, 'PATH');
  const name = valueCode(block, generator, 'NAME');
  const lines = collectLines(block, generator);
  return `await appendFile(${path}, ${name}, [${lines.join(', ')}]);`;
}

function generateCreateHexFile(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const path = valueCode(block, generator, 'PATH');
  const name = valueCode(block, generator, 'NAME');
  const bufferSize = Number(block.getFieldValue('BUFFER_SIZE')) || 65536;
  const sections: string[] = [];
  let section = block.getInputTargetBlock('SECTIONS');
  while (section) {
    if (!section.isInsertionMarker()) {
      const address = valueCode(section, generator, 'ADDRESS');
      const data = valueCode(section, generator, 'DATA');
      sections.push(`{ address: ${address}, data: ${data} }`);
    }
    section = section.getNextBlock();
  }
  return `await createHexFile(${path}, ${name}, ${bufferSize}, [${sections.join(', ')}]);`;
}

function generateEditRegistry(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const hkey = fieldValue(block, 'HKEY');
  const path = valueCode(block, generator, 'PATH');
  const name = valueCode(block, generator, 'NAME');
  const data = valueCode(block, generator, 'DATA');
  return `await updateRegistry(${JSON.stringify(hkey)}, ${path}, ${name}, ${data});`;
}

function generateDeleteRegistry(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const hkey = fieldValue(block, 'HKEY');
  const path = valueCode(block, generator, 'PATH');
  const name = valueCode(block, generator, 'NAME');
  return `await deleteRegistry(${JSON.stringify(hkey)}, ${path}, ${name});`;
}

function generateDownloadServerConfig(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const configName = fieldValue(block, 'CONFIG_NAME');
  const destPath = valueCode(block, generator, 'DEST_PATH');
  const config = findServerConfig(configName);
  const configUrl = config?.url ?? '';
  return `await downloadServerConfig(${JSON.stringify(configName)}, ${destPath}, ${JSON.stringify(configName)}, ${JSON.stringify(configUrl)});`;
}

function generateTextLiteral(block: Blockly.Block): string | [string, number] {
  return [`\`${compileTextLiteral(fieldValue(block, 'VALUE'))}\``, ORDER.ATOMIC];
}

function generateTextCompose(block: Blockly.Block, generator: Blockly.CodeGenerator): string | [string, number] {
  const itemCount = Number((block as unknown as { itemCount_?: number }).itemCount_ ?? 0);
  const parts: string[] = [];
  for (let i = 0; i < itemCount; i++) {
    const inputName = i === 0 ? 'VALUE_INPUT' : `VALUE_INPUT_${i}`;
    const target = block.getInputTargetBlock(inputName);
    if (!target) continue;
    const code = valueCode(block, generator, inputName);
    if (LINE_VARIABLE_TYPES.has(target.type)) {
      parts.push('${' + code + '}');
    } else {
      parts.push(toTemplateSegment(code));
    }
  }
  return [mergeAsTemplateLiteral(parts), ORDER.ATOMIC];
}

function generateCustomVariable(block: Blockly.Block, generator: Blockly.CodeGenerator): string | [string, number] {
  const targetId = fieldValue(block, 'VAR_NAME');
  const define = block.workspace.getBlockById(targetId);
  if (define && define.type === BLOCK_TYPES.DEFINE_CUSTOM_VAR && define.isEnabled()) {
    return [valueCode(define, generator, 'VALUE'), ORDER.ATOMIC];
  }
  return ['""', ORDER.ATOMIC];
}

function generateSetVariable(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const name = escapeIdentifier(fieldValue(block, 'VAR_NAME'));
  const value = valueCode(block, generator, 'VALUE');
  // `var` (not `let`) so setting the same name twice is not a redeclaration.
  return `var ${name} = ${value};`;
}

function generateGetVariable(block: Blockly.Block): string | [string, number] {
  const targetId = fieldValue(block, 'VAR_NAME');
  const setBlock = block.workspace.getBlockById(targetId);
  if (setBlock && setBlock.type === BLOCK_TYPES.SET_VARIABLE && setBlock.isEnabled()) {
    return [escapeIdentifier(fieldValue(setBlock, 'VAR_NAME')), ORDER.ATOMIC];
  }
  return ['""', ORDER.ATOMIC];
}

function generateGetOrStartServer(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const doBody = generator.statementToCode(block, 'DO').trim();
  const fallbackBody = generator.statementToCode(block, 'FALLBACK').trim();
  const fallback =
    fallbackBody ||
    'throw (__lnxServerError ?? new Error("No server available (no agents online or server not ready)."));';
  const doLines = doBody ? doBody.split('\n').map((line) => `    ${line}`) : [];
  const fallbackLines = fallback.split('\n').map((line) => `    ${line}`);
  // Wrapped in a block so two sibling blocks cannot redeclare the helpers.
  return [
    '{',
    '  let __lnxServer = null;',
    '  let __lnxServerError = null;',
    '  try {',
    '    if (typeof getOrStartServer !== "function") {',
    '      throw new Error("Get or Start Server runtime is missing getOrStartServer().");',
    '    }',
    '    __lnxServer = await getOrStartServer();',
    '  } catch (error) {',
    '    __lnxServerError = error;',
    '  }',
    '  const __lnxHasServer = Boolean(__lnxServer && typeof __lnxServer === "object" && (__lnxServer.ipAddress || __lnxServer.ip || __lnxServer.host) && (__lnxServer.serverPort || __lnxServer.port));',
    '  if (__lnxHasServer) {',
    ...doLines,
    '  } else {',
    ...fallbackLines,
    '  }',
    '}',
  ].join('\n');
}

function generateRunInstaller(block: Blockly.Block, generator: Blockly.CodeGenerator): string {
  const path = valueCode(block, generator, 'PATH');
  const name = valueCode(block, generator, 'NAME');
  const args: string[] = [];
  let arg = block.getInputTargetBlock('args');
  while (arg) {
    if (!arg.isInsertionMarker()) {
      if (arg.type === BLOCK_TYPES.INSTALLER_ARG) {
        const key = fieldValue(arg, 'KEY') || '/S';
        const value = valueCode(arg, generator, 'VALUE_INPUT');
        args.push(`{ ${JSON.stringify(key)}: ${value} }`);
      } else if (arg.type === BLOCK_TYPES.INSTALLER_ARG_STRING) {
        args.push(valueCode(arg, generator, 'VALUE_INPUT'));
      }
    }
    arg = arg.getNextBlock();
  }
  return `await runInstaller(${path}, ${name}, [${args.join(', ')}]);`;
}

// ── Registration ──────────────────────────────────────────────────────

type BlockHandler = (
  block: Blockly.Block,
  generator: Blockly.CodeGenerator,
) => string | [string, number] | null;

export function registerGenerators(generator: Blockly.CodeGenerator): void {
  const handlers: Record<string, BlockHandler> = {
    [BLOCK_TYPES.START]: generateStart,
    [BLOCK_TYPES.RUN]: generateRun,
    [BLOCK_TYPES.RUN_COMMAND]: generateRunCommand,
    [BLOCK_TYPES.KEY_VALUE_PAIR]: () => '',
    [BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR]: () => '',

    [BLOCK_TYPES.CREATE_FILE]: generateCreateFile,
    [BLOCK_TYPES.REMOVE_FILE]: (block, gen) =>
      `await removeFile(${valueCode(block, gen, 'PATH')}, ${valueCode(block, gen, 'NAME')});`,
    [BLOCK_TYPES.COPY_FILE]: (block, gen) =>
      `await copyFile(${valueCode(block, gen, 'SRC_PATH')}, ${valueCode(block, gen, 'SRC_NAME')}, ${valueCode(block, gen, 'DEST_PATH')}, ${valueCode(block, gen, 'DEST_NAME')});`,
    [BLOCK_TYPES.MOVE_FILE]: (block, gen) =>
      `await moveFile(${valueCode(block, gen, 'SRC_PATH')}, ${valueCode(block, gen, 'SRC_NAME')}, ${valueCode(block, gen, 'DEST_PATH')}, ${valueCode(block, gen, 'DEST_NAME')});`,
    [BLOCK_TYPES.FIND_REPLACE_IN_FILE]: (block, gen) =>
      `await findReplaceInFile(${valueCode(block, gen, 'PATH')}, ${valueCode(block, gen, 'FILENAME')}, ${valueCode(block, gen, 'KEY')}, ${valueCode(block, gen, 'VALUE')});`,
    [BLOCK_TYPES.APPEND_FILE]: generateAppendFile,
    [BLOCK_TYPES.LINE_LITERAL]: () => '',

    [BLOCK_TYPES.CREATE_FOLDER]: (block, gen) =>
      `await createFolder(${valueCode(block, gen, 'PATH')}, ${valueCode(block, gen, 'NAME')});`,
    [BLOCK_TYPES.REMOVE_FOLDER]: (block, gen) =>
      `await removeFolder(${valueCode(block, gen, 'PATH')}, ${valueCode(block, gen, 'NAME')});`,
    [BLOCK_TYPES.COPY_FOLDER]: (block, gen) =>
      `await copyFolder(${valueCode(block, gen, 'SRC_PATH')}, ${valueCode(block, gen, 'SRC_NAME')}, ${valueCode(block, gen, 'DEST_PATH')}, ${valueCode(block, gen, 'DEST_NAME')});`,
    [BLOCK_TYPES.MOVE_FOLDER]: (block, gen) =>
      `await moveFolder(${valueCode(block, gen, 'SRC_PATH')}, ${valueCode(block, gen, 'SRC_NAME')}, ${valueCode(block, gen, 'DEST_PATH')}, ${valueCode(block, gen, 'DEST_NAME')});`,

    [BLOCK_TYPES.CREATE_HEX_FILE]: generateCreateHexFile,
    [BLOCK_TYPES.HEX_SECTION]: () => '',
    [BLOCK_TYPES.UTF16LE_ENCODE]: (block, gen) =>
      [`toUtf16LE(${valueCode(block, gen, 'TEXT')})`, ORDER.ATOMIC],
    [BLOCK_TYPES.ANSI_ENCODE]: (block, gen) =>
      [`toANSI(${valueCode(block, gen, 'TEXT')})`, ORDER.ATOMIC],

    [BLOCK_TYPES.EDIT_REGISTRY]: generateEditRegistry,
    [BLOCK_TYPES.DELETE_REGISTRY]: generateDeleteRegistry,

    [BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG]: generateDownloadServerConfig,

    [BLOCK_TYPES.GAMEEXE_VARIABLE]: () => ['executable', ORDER.ATOMIC],
    [BLOCK_TYPES.USERNAME_VARIABLE]: () => ['username', ORDER.ATOMIC],
    [BLOCK_TYPES.PORT_VARIABLE]: () => ['port', ORDER.ATOMIC],
    [BLOCK_TYPES.MAXPLAYERS_VARIABLE]: () => ['maxPlayers', ORDER.ATOMIC],
    [BLOCK_TYPES.IP_VARIABLE]: () => ['ipAddress', ORDER.ATOMIC],
    [BLOCK_TYPES.GAMEID_VARIABLE]: () => ['id', ORDER.ATOMIC],
    [BLOCK_TYPES.GAMENAME_VARIABLE]: () => ['name', ORDER.ATOMIC],
    [BLOCK_TYPES.INSTALLPATH_VARIABLE]: () => ['installPath', ORDER.ATOMIC],
    // Known gap: the spec lists no runtime identifier for game type. Emit an
    // empty string so blockToCode never throws for an unregistered type.
    [BLOCK_TYPES.GAMETYPE_VARIABLE]: () => ['""', ORDER.ATOMIC],
    [BLOCK_TYPES.GAMEKEY_VARIABLE]: () => ['gameKey', ORDER.ATOMIC],
    [BLOCK_TYPES.QUERYPORT_VARIABLE]: () => ['queryPort', ORDER.ATOMIC],

    [BLOCK_TYPES.TEXT_LITERAL]: generateTextLiteral,
    [BLOCK_TYPES.TEXT_COMPOSE]: generateTextCompose,
    [BLOCK_TYPES.TEXT_COMPOSE_CONTAINER]: () => '',
    [BLOCK_TYPES.TEXT_COMPOSE_ITEM]: () => '',

    [BLOCK_TYPES.CUSTOM_VAR_FRAME]: () => '',
    [BLOCK_TYPES.DEFINE_CUSTOM_VAR]: () => '',
    [BLOCK_TYPES.CUSTOM_VARIABLE]: generateCustomVariable,
    [BLOCK_TYPES.SET_VARIABLE]: generateSetVariable,
    [BLOCK_TYPES.GET_VARIABLE]: generateGetVariable,

    [BLOCK_TYPES.GET_OR_START_SERVER]: generateGetOrStartServer,
    [BLOCK_TYPES.GAME_SERVER_IP]: () => ['gameServerIp', ORDER.ATOMIC],
    [BLOCK_TYPES.GAME_SERVER_PORT]: () => ['gameServerPort', ORDER.ATOMIC],
    [BLOCK_TYPES.GAME_SERVER_ADDRESS]: () => ['gameServerIp + ":" + gameServerPort', ORDER.ATOMIC],

    [BLOCK_TYPES.PACKAGE_FILE_VARIABLE]: () => ['packageFile', ORDER.ATOMIC],
    [BLOCK_TYPES.PACKAGE_LOCATION_VARIABLE]: () => ['packageLocation', ORDER.ATOMIC],
    [BLOCK_TYPES.EXTRACT_ARCHIVE]: (block, gen) =>
      `await extractArchive(${valueCode(block, gen, 'SRC_PATH')}, ${valueCode(block, gen, 'SRC_NAME')}, ${valueCode(block, gen, 'DEST_PATH')});`,
    [BLOCK_TYPES.RUN_INSTALLER]: generateRunInstaller,
    [BLOCK_TYPES.INSTALLER_ARG]: () => '',
    [BLOCK_TYPES.INSTALLER_ARG_STRING]: () => '',
  };

  for (const [type, handler] of Object.entries(handlers)) {
    generator.forBlock[type] = handler;
  }
}

// ── Entry points ──────────────────────────────────────────────────────

/** Find the first non-shadow Start block, or null. */
export function findStartBlock(workspace: Blockly.WorkspaceSvg): Blockly.Block | null {
  const starts = workspace.getBlocksByType(BLOCK_TYPES.START, false);
  return starts.find((block) => !block.isShadow()) ?? null;
}

/**
 * Generate code for a workspace. Code generation always starts at the single
 * Start block and follows its statement chain; disconnected blocks are
 * excluded because they are disabled and blockToCode skips disabled blocks.
 */
export function generateCode(workspace: Blockly.WorkspaceSvg): string {
  const start = findStartBlock(workspace);
  if (!start) return '';
  const result = jsGenerator.blockToCode(start);
  return (Array.isArray(result) ? result[0] : result).trim();
}
