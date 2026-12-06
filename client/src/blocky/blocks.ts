import { javascriptGenerator } from 'blockly/javascript';
import type * as Blockly from 'blockly';
import { getWorkspaceServerContext, serverContextOptions, ServerContextDropdown } from './server-context';

const getJavaScriptGenerator = (Blockly: any) => {
    return Blockly.JavaScript ?? Blockly.javascriptGenerator ?? javascriptGenerator;
};

// Module-level registry of server configs — updated by setServerConfigs()
interface ServerConfigEntry { name: string; url: string; }
let _serverConfigs: ServerConfigEntry[] = [];

export function setServerConfigs(configs: ServerConfigEntry[]): void {
    _serverConfigs = configs.filter((c) => c.name);
}

// Module-level registry of custom user-defined variables — updated by setCustomVars()
export interface CustomVarEntry { name: string; value: string; }
let _customVars: CustomVarEntry[] = [];

export function setCustomVars(vars: CustomVarEntry[]): void {
    _customVars = vars.filter((v) => v.name.trim());
}

export const BLOCK_TYPES = {
    START: 'start_block',
    RUN: 'run_block',
    RUN_COMMAND: 'run_command',
    CREATE_FOLDER: 'create_folder',
    CREATE_FILE: 'create_file',
    REMOVE_FOLDER: 'remove_folder',
    REMOVE_FILE: 'remove_file',
    COPY_FILE: 'copy_file',
    COPY_FOLDER: 'copy_folder',
    MOVE_FILE: 'move_file',
    MOVE_FOLDER: 'move_folder',
    KEY_VALUE_PAIR: 'key_value_pair',
    KEY_EQUALS_VALUE_PAIR: 'key_equals_value_pair',
    GAME_EXE: 'gameexe_variable',
    USERNAME: 'username_variable',
    PORT: 'port_variable',
    MAX_PLAYERS: 'maxplayers_variable',
    IP: 'ip_variable',
    GAME_ID: 'gameid_variable',
    GAME_NAME: 'gamename_variable',
    INSTALL_PATH: 'installpath_variable',
    GAME_TYPE: 'gametype_variable',
    GAME_KEY: 'gamekey_variable',
    QUERY_PORT: 'queryport_variable',
    RECON_PORT: 'reconport_variable',
    RECON_PASS: 'reconpass_variable',
    EDIT_REGISTRY: 'edit_registry',
    DELETE_REGISTRY: 'delete_registry',
    TEXT_LITERAL: 'text_literal',
    TEXT_COMPOSE: 'text_compose',
    TEXT_COMPOSE_CONTAINER: 'text_compose_container',
    TEXT_COMPOSE_ITEM: 'text_compose_item',
    LINE: 'line_literal',
    CREATE_HEX_FILE: 'create_hex_file',
    CREATE_HEX_FILE_DYNAMIC: 'create_hex_file_dynamic',
    HEX_BYTE_LENGTH: 'hex_byte_length',
    HEX_SECTION: 'hex_section',
    UTF16LE: 'utf16le_encode',
    ANSI_ENCODE: 'ansi_encode',
    SIGN_BYTES: 'sign_bytes',
    SHA1_PREFIX: 'sha1_prefix',
    HEX_TO_BYTES: 'hex_to_bytes',
    TEXT_HASH_48: 'text_hash_48',
    NUMBER_VALUE: 'number_value',
    BIGINT_VALUE: 'bigint_value',
    TO_BIGINT: 'to_bigint',
    BIGINT_AS_UINT_N: 'bigint_as_uint_n',
    BIGINT_OPERATION: 'bigint_operation',
    NUMBER_TO_STRING: 'number_to_string',
    TEXT_UPPERCASE: 'text_uppercase',
    TEXT_LOWERCASE: 'text_lowercase',
    TEXT_PAD_START: 'text_pad_start',
    TEXT_PAD_END: 'text_pad_end',
    TEXT_LENGTH: 'text_length_value',
    TEXT_IF_EQUAL: 'text_if_equal',
    TEXT_REPLACE_PATTERN: 'text_replace_pattern',
    TEXT_CHAR_CODE: 'text_char_code',
    ASSERT_TEXT_LENGTH: 'assert_text_length',
    FOR_INDEX: 'for_index',
    ASSIGN_VARIABLE: 'assign_variable',
    FIND_REPLACE_IN_FILE: 'find_replace_in_file',
    SET_INI_VALUE: 'set_ini_value',
    SET_GVAS_NAME: 'set_gvas_name',
    FIND_SUBFOLDER: 'find_subfolder',
    APPEND_FILE: 'append_file',
    DOWNLOAD_SERVER_CONFIG: 'download_server_config',
    DOWNLOAD_LIBRARY_FILE: 'download_library_file',
    PACKAGE_FILE: 'package_file_variable',
    PACKAGE_LOCATION: 'package_location_variable',
    EXTRACT_ARCHIVE: 'extract_archive',
    RUN_INSTALLER: 'run_installer',
    INSTALLER_ARG: 'installer_arg',
    INSTALLER_ARG_STRING: 'installer_arg_string',
    CUSTOM_VARIABLE: 'custom_variable',
    DEFINE_CUSTOM_VAR: 'define_custom_var',
    CUSTOM_VAR_FRAME: 'custom_var_frame',
    SET_VARIABLE: 'set_variable',
    GET_VARIABLE: 'get_variable',
    GET_CONFIG_VALUE: 'get_config_value',
    GET_OR_START_SERVER: 'get_or_start_server',
    GAME_SERVER_IP: 'game_server_ip',
    GAME_SERVER_PORT: 'game_server_port',
    GAME_SERVER_ADDRESS: 'game_server_address',
};

/**
 * Returns only define_custom_var blocks that are connected inside a custom_var_frame.
 * Blocks floating loose on the canvas are excluded from the dropdown and generator.
 */
const getFramedDefineBlocks = (workspace: any): any[] => {
    const frames: any[] = workspace.getBlocksByType(BLOCK_TYPES.CUSTOM_VAR_FRAME, false);
    const result: any[] = [];
    for (const frame of frames) {
        let block = frame.getInputTargetBlock?.('VARS') ?? null;
        while (block) {
            if (block.type === BLOCK_TYPES.DEFINE_CUSTOM_VAR) {
                result.push(block);
            }
            block = block.getNextBlock?.() ?? null;
        }
    }
    return result;
};

export const registerBlocks = (blockly: typeof Blockly) => {
    if (!blockly?.Blocks) {
        throw new Error('Blockly is not available.');
    }

    const joinBlocks = [
        { type: 'server_join_link', message0: 'Server Join Link', output: 'String', colour: '#7566c2' },
        { type: 'launch_argument', message0: 'Argument %1',
            args0: [{ type: 'input_value', name: 'VALUE', check: 'String' }],
            previousStatement: 'key_value_pair', nextStatement: 'key_value_pair', colour: '#2ea85a' },
        { type: 'read_server_text', message0: 'Read server text file %1',
            args0: [{ type: 'input_value', name: 'FILE', check: 'String' }],
            output: 'String', colour: '#5b93d4' },
        { type: 'http_request_json', message0: '%1 JSON from local URL %2 bearer token %3 JSON body %4',
            args0: [
                { type: 'field_dropdown', name: 'METHOD', options: [['GET', 'GET'], ['POST', 'POST']] },
                { type: 'input_value', name: 'URL', check: 'String' },
                { type: 'input_value', name: 'TOKEN', check: 'String' },
                { type: 'input_value', name: 'BODY', check: 'Object' },
            ], inputsInline: false, output: 'Object', colour: '#7566c2' },
        { type: 'json_text_body', message0: 'JSON field %1 with text %2',
            args0: [
                { type: 'field_input', name: 'KEY', text: 'key' },
                { type: 'input_value', name: 'VALUE', check: 'String' },
            ], output: 'Object', colour: '#7566c2' },
        { type: 'json_text_at_path', message0: 'JSON %1 text at path %2',
            args0: [
                { type: 'input_value', name: 'OBJECT', check: 'Object' },
                { type: 'field_input', name: 'PATH', text: 'key' },
            ], output: 'String', colour: '#7566c2' },
        { type: 'discard_json', message0: 'Ignore JSON result %1',
            args0: [{ type: 'input_value', name: 'OBJECT', check: 'Object' }],
            previousStatement: 'COMMAND', nextStatement: 'COMMAND', colour: '#7566c2' },
        { type: 'return_join_link', message0: 'Return Join Link %1',
            args0: [{ type: 'input_value', name: 'LINK', check: 'String' }],
            previousStatement: 'COMMAND', colour: '#7566c2' },
    ];
    blockly.defineBlocksWithJsonArray(joinBlocks.filter(({ type }) => !blockly.Blocks[type]));

    if (!blockly.Blocks[BLOCK_TYPES.START]) {
        blockly.Blocks[BLOCK_TYPES.START] = {
            init() {
                this.appendDummyInput().appendField('Start');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#6e39f5');
                this.setTooltip('Entry point');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.RUN]) {
        blockly.Blocks[BLOCK_TYPES.RUN] = {
            init() {
                const gameExeInput = this.appendValueInput('gameEXE')
                    .setCheck('String')
                    .appendField('Run');
                gameExeInput.connection?.setShadowState({
                    type: BLOCK_TYPES.GAME_EXE,
                });
                this.appendStatementInput('launchParams')
                    .setCheck(BLOCK_TYPES.KEY_VALUE_PAIR)
                    .appendField('Launch Params');
                this.setPreviousStatement(true, 'COMMAND');
                this.setColour('#2ea85a');
                this.setTooltip('Run game executable');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.RUN_COMMAND]) {
        blockly.Blocks[BLOCK_TYPES.RUN_COMMAND] = {
            init() {
                const commandInput = this.appendValueInput('COMMAND')
                    .setCheck('String')
                    .appendField('Run Command');
                commandInput.connection?.setShadowState({
                    type: BLOCK_TYPES.TEXT_COMPOSE,
                });

                const cwdInput = this.appendValueInput('CWD')
                    .setCheck('String')
                    .appendField('Working Dir');
                cwdInput.connection?.setShadowState({
                    type: BLOCK_TYPES.TEXT_COMPOSE,
                });

                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#2ea85a');
                this.setTooltip('Run an arbitrary command (e.g. npm install) in an optional working directory. Commands run in a separate window/detached from the agent.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.KEY_VALUE_PAIR]) {
        blockly.Blocks[BLOCK_TYPES.KEY_VALUE_PAIR] = {
            init() {
                this.appendDummyInput().appendField('Key Value Pair');
                const valueInput = this.appendValueInput('VALUE_INPUT')
                    .setCheck('String')
                    .appendField('Key')
                    .appendField(new blockly.FieldTextInput('key'), 'KEY')
                    .appendField('Value');
                this.setPreviousStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
                this.setNextStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
                this.setColour('#227a3f');
                this.setTooltip('Launch parameter key/value pair');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) {
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                        if (ids.includes(this.id)) {
                            const conn = this.getInput('VALUE_INPUT')?.connection;
                            if (conn && !conn.targetBlock()) {
                                const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                                b.initSvg?.(); b.render?.();
                                if (b.outputConnection) conn.connect(b.outputConnection);
                            }
                        }
                    }

                    if (event?.type === blockly.Events.BLOCK_DELETE) {
                        return;
                    }

                    const workspaceWithDragState = this.workspace as {
                        isDragging?: () => boolean;
                    };

                    if (workspaceWithDragState.isDragging?.()) {
                        return;
                    }

                    let topPair: any = this;
                    let parent = topPair.getParent?.() ?? null;

                    while (
                        parent?.type === BLOCK_TYPES.KEY_VALUE_PAIR ||
                        parent?.type === BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR
                    ) {
                        topPair = parent;
                        parent = parent.getParent?.() ?? null;
                    }

                    if (parent?.type !== BLOCK_TYPES.RUN) {
                        this.setWarningText(
                            'Key Value Pair can only be used inside Run > Launch Params.',
                        );
                        return;
                    }

                    const firstPair =
                        parent.getInputTargetBlock?.('launchParams') ?? null;
                    let cursor = firstPair;

                    while (cursor) {
                        if (cursor === topPair) {
                            this.setWarningText(null);
                            return;
                        }

                        cursor = cursor.getNextBlock?.() ?? null;
                    }

                    if (!firstPair && this === topPair) {
                        this.setWarningText(null);
                        return;
                    }

                    this.setWarningText(
                        'Key Value Pair can only be used inside Run > Launch Params.',
                    );
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR]) {
        blockly.Blocks[BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR] = {
            init() {
                this.appendDummyInput().appendField('Key=Value Pair');
                const valueInput = this.appendValueInput('VALUE_INPUT')
                    .setCheck('String')
                    .appendField('Key')
                    .appendField(new blockly.FieldTextInput('key'), 'KEY')
                    .appendField('=')
                    .appendField('Value');
                this.setPreviousStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
                this.setNextStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
                this.setColour('#227a3f');
                this.setTooltip('Launch parameter key=value pair (single argument)');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) {
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const ids = Array.isArray(event.ids)
                            ? event.ids
                            : event.blockId
                                ? [event.blockId]
                                : [];
                        if (ids.includes(this.id)) {
                            const conn = this.getInput('VALUE_INPUT')?.connection;
                            if (conn && !conn.targetBlock()) {
                                const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                                b.initSvg?.(); b.render?.();
                                if (b.outputConnection) conn.connect(b.outputConnection);
                            }
                        }
                    }

                    if (event?.type === blockly.Events.BLOCK_DELETE) {
                        return;
                    }

                    const workspaceWithDragState = this.workspace as {
                        isDragging?: () => boolean;
                    };

                    if (workspaceWithDragState.isDragging?.()) {
                        return;
                    }

                    let topPair: any = this;
                    let parent = topPair.getParent?.() ?? null;

                    while (
                        parent?.type === BLOCK_TYPES.KEY_VALUE_PAIR ||
                        parent?.type === BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR
                    ) {
                        topPair = parent;
                        parent = parent.getParent?.() ?? null;
                    }

                    if (parent?.type !== BLOCK_TYPES.RUN) {
                        this.setWarningText(
                            'Launch Params can only be used inside Run > Launch Params.',
                        );
                        return;
                    }

                    const firstPair = parent.getInputTargetBlock?.('launchParams') ?? null;
                    let cursor = firstPair;

                    while (cursor) {
                        if (cursor === topPair) {
                            this.setWarningText(null);
                            return;
                        }

                        cursor = cursor.getNextBlock?.() ?? null;
                    }

                    if (!firstPair && this === topPair) {
                        this.setWarningText(null);
                        return;
                    }

                    this.setWarningText(
                        'Launch Params can only be used inside Run > Launch Params.',
                    );
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.CREATE_FOLDER]) {
        blockly.Blocks[BLOCK_TYPES.CREATE_FOLDER] = {
            init() {
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Create Folder')
                    .appendField('Path');
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('Folder Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#3da882');
                this.setTooltip('Create folder by path and name');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['PATH', 'NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.CREATE_FILE]) {
        blockly.Blocks[BLOCK_TYPES.CREATE_FILE] = {
            init() {
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Create File')
                    .appendField('Path');
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('File Name');
                this.appendStatementInput('LINES')
                    .setCheck(BLOCK_TYPES.LINE)
                    .appendField('Lines');

                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Create file by path, name, and line blocks');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) {
                        return;
                    }

                    const relevantEvent =
                        event?.type === blockly.Events.BLOCK_CREATE ||
                        event?.type === blockly.Events.FINISHED_LOADING;

                    if (!relevantEvent) {
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const createdIds = Array.isArray(event.ids)
                            ? event.ids
                            : event.blockId
                                ? [event.blockId]
                                : [];

                        if (!createdIds.includes(this.id)) {
                            return;
                        }

                        for (const inputName of ['PATH', 'NAME']) {
                            const conn = this.getInput(inputName)?.connection;
                            if (!conn || conn.targetBlock()) continue;
                            const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                            b.initSvg?.(); b.render?.();
                            if (b.outputConnection) conn.connect(b.outputConnection);
                        }
                    }

                    const linesConnection = this.getInput('LINES')?.connection;

                    if (!linesConnection || linesConnection.targetBlock()) {
                        return;
                    }

                    const lineBlock = this.workspace.newBlock(BLOCK_TYPES.LINE);
                    lineBlock.initSvg?.();
                    lineBlock.render?.();

                    if (lineBlock.previousConnection) {
                        linesConnection.connect(lineBlock.previousConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.REMOVE_FOLDER]) {
        blockly.Blocks[BLOCK_TYPES.REMOVE_FOLDER] = {
            init() {
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Remove Folder')
                    .appendField('Path');
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('Folder Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#3da882');
                this.setTooltip('Remove folder by path and name');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['PATH', 'NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.REMOVE_FILE]) {
        blockly.Blocks[BLOCK_TYPES.REMOVE_FILE] = {
            init() {
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Remove File')
                    .appendField('Path');
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('File Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Remove file by path and name');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['PATH', 'NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.COPY_FILE]) {
        blockly.Blocks[BLOCK_TYPES.COPY_FILE] = {
            init() {
                const srcPathInput = this.appendValueInput('SRC_PATH')
                    .setCheck('String')
                    .appendField('Copy File')
                    .appendField('From Path');
                const srcNameInput = this.appendValueInput('SRC_NAME')
                    .setCheck('String')
                    .appendField('File Name');
                const destPathInput = this.appendValueInput('DEST_PATH')
                    .setCheck('String')
                    .appendField('To Path');
                const destNameInput = this.appendValueInput('DEST_NAME')
                    .setCheck('String')
                    .appendField('New Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Copy a file from source to destination');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['SRC_PATH', 'SRC_NAME', 'DEST_PATH', 'DEST_NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.COPY_FOLDER]) {
        blockly.Blocks[BLOCK_TYPES.COPY_FOLDER] = {
            init() {
                const srcPathInput = this.appendValueInput('SRC_PATH')
                    .setCheck('String')
                    .appendField('Copy Folder')
                    .appendField('From Path');
                const srcNameInput = this.appendValueInput('SRC_NAME')
                    .setCheck('String')
                    .appendField('Folder Name');
                const destPathInput = this.appendValueInput('DEST_PATH')
                    .setCheck('String')
                    .appendField('To Path');
                const destNameInput = this.appendValueInput('DEST_NAME')
                    .setCheck('String')
                    .appendField('New Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#3da882');
                this.setTooltip('Copy a folder from source to destination');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['SRC_PATH', 'SRC_NAME', 'DEST_PATH', 'DEST_NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.MOVE_FILE]) {
        blockly.Blocks[BLOCK_TYPES.MOVE_FILE] = {
            init() {
                const srcPathInput = this.appendValueInput('SRC_PATH')
                    .setCheck('String')
                    .appendField('Move File')
                    .appendField('From Path');
                const srcNameInput = this.appendValueInput('SRC_NAME')
                    .setCheck('String')
                    .appendField('File Name');
                const destPathInput = this.appendValueInput('DEST_PATH')
                    .setCheck('String')
                    .appendField('To Path');
                const destNameInput = this.appendValueInput('DEST_NAME')
                    .setCheck('String')
                    .appendField('New Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Move a file from source to destination');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['SRC_PATH', 'SRC_NAME', 'DEST_PATH', 'DEST_NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.MOVE_FOLDER]) {
        blockly.Blocks[BLOCK_TYPES.MOVE_FOLDER] = {
            init() {
                const srcPathInput = this.appendValueInput('SRC_PATH')
                    .setCheck('String')
                    .appendField('Move Folder')
                    .appendField('From Path');
                const srcNameInput = this.appendValueInput('SRC_NAME')
                    .setCheck('String')
                    .appendField('Folder Name');
                const destPathInput = this.appendValueInput('DEST_PATH')
                    .setCheck('String')
                    .appendField('To Path');
                const destNameInput = this.appendValueInput('DEST_NAME')
                    .setCheck('String')
                    .appendField('New Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#3da882');
                this.setTooltip('Move a folder from source to destination');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['SRC_PATH', 'SRC_NAME', 'DEST_PATH', 'DEST_NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.CREATE_HEX_FILE]) {
        blockly.Blocks[BLOCK_TYPES.CREATE_HEX_FILE] = {
            init() {
                this.appendDummyInput()
                    .appendField('Create Hex File');
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Path');
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('File Name');
                this.appendDummyInput()
                    .appendField('Buffer Size')
                    .appendField(
                        new blockly.FieldNumber(65536, 1, Infinity, 1),
                        'BUFFER_SIZE',
                    );
                this.appendStatementInput('SECTIONS')
                    .setCheck(BLOCK_TYPES.HEX_SECTION)
                    .appendField('Sections');

                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setInputsInline(false);
                this.setColour('#6c5292');
                this.setTooltip('Create a hex/binary file by writing data at specified addresses');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) {
                        return;
                    }

                    const relevantEvent =
                        event?.type === blockly.Events.BLOCK_CREATE ||
                        event?.type === blockly.Events.FINISHED_LOADING;

                    if (!relevantEvent) {
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const createdIds = Array.isArray(event.ids)
                            ? event.ids
                            : event.blockId
                                ? [event.blockId]
                                : [];

                        if (!createdIds.includes(this.id)) {
                            return;
                        }

                        for (const inputName of ['PATH', 'NAME']) {
                            const conn = this.getInput(inputName)?.connection;
                            if (!conn || conn.targetBlock()) continue;
                            const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                            b.initSvg?.(); b.render?.();
                            if (b.outputConnection) conn.connect(b.outputConnection);
                        }
                    }

                    const sectionsConnection = this.getInput('SECTIONS')?.connection;

                    if (!sectionsConnection || sectionsConnection.targetBlock()) {
                        return;
                    }

                    const sectionBlock = this.workspace.newBlock(BLOCK_TYPES.HEX_SECTION);
                    sectionBlock.initSvg?.();
                    sectionBlock.render?.();

                    if (sectionBlock.previousConnection) {
                        sectionsConnection.connect(sectionBlock.previousConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.CREATE_HEX_FILE_DYNAMIC]) {
        blockly.Blocks[BLOCK_TYPES.CREATE_HEX_FILE_DYNAMIC] = {
            init() {
                this.appendDummyInput().appendField('Create Hex File');
                this.appendValueInput('PATH').setCheck('String').appendField('Path');
                this.appendValueInput('NAME').setCheck('String').appendField('File Name');
                this.appendValueInput('SIZE').setCheck('Number').appendField('Buffer Size');
                this.appendStatementInput('SECTIONS').setCheck(BLOCK_TYPES.HEX_SECTION).appendField('Sections');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#6c5292');
                this.setTooltip('Create a binary file with a computed buffer size and hex sections.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.HEX_BYTE_LENGTH]) {
        blockly.Blocks[BLOCK_TYPES.HEX_BYTE_LENGTH] = {
            init() {
                this.appendValueInput('HEX').setCheck('String').appendField('hex byte length');
                this.setOutput(true, 'Number');
                this.setColour('#6c5292');
                this.setTooltip('Count bytes represented by valid hexadecimal text.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.HEX_SECTION]) {
        blockly.Blocks[BLOCK_TYPES.HEX_SECTION] = {
            init() {
                const addressInput = this.appendValueInput('ADDRESS')
                    .setCheck('String')
                    .appendField('Hex Section')
                    .appendField('Address');
                const dataInput = this.appendValueInput('DATA')
                    .setCheck('String')
                    .appendField('Data');

                this.setPreviousStatement(true, BLOCK_TYPES.HEX_SECTION);
                this.setNextStatement(true, BLOCK_TYPES.HEX_SECTION);
                this.setInputsInline(false);
                this.setColour('#3d2a55');
                this.setTooltip('Write data at a specific address/offset in the hex file');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['ADDRESS', 'DATA']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_EXE]) {
        blockly.Blocks[BLOCK_TYPES.GAME_EXE] = {
            init() {
                this.appendDummyInput().appendField('game executable');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('game executable name');
                this.setHelpUrl('');

            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.USERNAME]) {
        blockly.Blocks[BLOCK_TYPES.USERNAME] = {
            init() {
                this.appendDummyInput().appendField('username');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('username');
                this.setHelpUrl('');

            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.PORT]) {
        blockly.Blocks[BLOCK_TYPES.PORT] = {
            init() {
                this.appendDummyInput().appendField('port');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('server port number');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.MAX_PLAYERS]) {
        blockly.Blocks[BLOCK_TYPES.MAX_PLAYERS] = {
            init() {
                this.appendDummyInput().appendField('max players');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('maximum number of players');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.IP]) {
        blockly.Blocks[BLOCK_TYPES.IP] = {
            init() {
                this.appendDummyInput().appendField('ip address');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('server IP address');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_ID]) {
        blockly.Blocks[BLOCK_TYPES.GAME_ID] = {
            init() {
                this.appendDummyInput().appendField('game id');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('game id');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_NAME]) {

        blockly.Blocks[BLOCK_TYPES.GAME_NAME] = {
            init() {
                this.appendDummyInput().appendField('game name');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('game name');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.INSTALL_PATH]) {
        blockly.Blocks[BLOCK_TYPES.INSTALL_PATH] = {
            init() {
                this.appendDummyInput().appendField('install path');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('game install path');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_TYPE]) {
        blockly.Blocks[BLOCK_TYPES.GAME_TYPE] = {
            init() {
                this.appendDummyInput().appendField('game type');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('game type');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_KEY]) {
        blockly.Blocks[BLOCK_TYPES.GAME_KEY] = {
            init() {
                this.appendDummyInput().appendField('game key');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('game key assigned to user');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.QUERY_PORT]) {
        blockly.Blocks[BLOCK_TYPES.QUERY_PORT] = {
            init() {
                this.appendDummyInput().appendField('query port');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('port used for GameDig server queries');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.RECON_PORT]) {
        blockly.Blocks[BLOCK_TYPES.RECON_PORT] = {
            init() {
                this.appendDummyInput().appendField('reconPort');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('RCON port saved in this server\'s RCON settings');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.RECON_PASS]) {
        blockly.Blocks[BLOCK_TYPES.RECON_PASS] = {
            init() {
                this.appendDummyInput().appendField('reconPassword');
                this.setOutput(true, 'String');
                this.setColour('#4fb6d8');
                this.setTooltip('RCON password saved in this server\'s RCON settings');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.EDIT_REGISTRY]) {
        blockly.Blocks[BLOCK_TYPES.EDIT_REGISTRY] = {
            init() {
                this.appendDummyInput()
                    .appendField('Update Registry')
                    .appendField(
                        new blockly.FieldDropdown([
                            ['HKEY_CURRENT_USER', 'HKEY_CURRENT_USER'],
                            ['HKEY_LOCAL_MACHINE', 'HKEY_LOCAL_MACHINE'],
                            ['HKEY_CLASSES_ROOT', 'HKEY_CLASSES_ROOT'],
                            ['HKEY_USERS', 'HKEY_USERS'],
                            ['HKEY_CURRENT_CONFIG', 'HKEY_CURRENT_CONFIG'],
                        ]),
                        'HKEY',
                    );
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Path');
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('Name');
                const dataInput = this.appendValueInput('DATA')
                    .setCheck('String')
                    .appendField('Data');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#e05252');
                this.setTooltip('Edit Windows Registry');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['PATH', 'NAME', 'DATA']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.DELETE_REGISTRY]) {
        blockly.Blocks[BLOCK_TYPES.DELETE_REGISTRY] = {
            init() {
                this.appendDummyInput()
                    .appendField('Delete Registry')
                    .appendField(
                        new blockly.FieldDropdown([
                            ['HKEY_CURRENT_USER', 'HKEY_CURRENT_USER'],
                            ['HKEY_LOCAL_MACHINE', 'HKEY_LOCAL_MACHINE'],
                            ['HKEY_CLASSES_ROOT', 'HKEY_CLASSES_ROOT'],
                            ['HKEY_USERS', 'HKEY_USERS'],
                            ['HKEY_CURRENT_CONFIG', 'HKEY_CURRENT_CONFIG'],
                        ]),
                        'HKEY',
                    );
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Path');
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('Name');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#e05252');
                this.setTooltip('Delete Windows Registry entry');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['PATH', 'NAME']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.PACKAGE_FILE]) {
        blockly.Blocks[BLOCK_TYPES.PACKAGE_FILE] = {
            init() {
                this.appendDummyInput().appendField('package file');
                this.setOutput(true, 'String');
                this.setColour('#c87941');
                this.setTooltip('Path to the downloaded package installer file');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.PACKAGE_LOCATION]) {
        blockly.Blocks[BLOCK_TYPES.PACKAGE_LOCATION] = {
            init() {
                this.appendDummyInput().appendField('package location');
                this.setOutput(true, 'String');
                this.setColour('#c87941');
                this.setTooltip('Directory where the downloaded package file is stored');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.EXTRACT_ARCHIVE]) {
        blockly.Blocks[BLOCK_TYPES.EXTRACT_ARCHIVE] = {
            init() {
                this.appendValueInput('SRC_PATH')
                    .setCheck('String')
                    .appendField('Extract Archive')
                    .appendField('From Path');
                this.appendValueInput('SRC_NAME')
                    .setCheck('String')
                    .appendField('File Name');
                this.appendValueInput('DEST_PATH')
                    .setCheck('String')
                    .appendField('To Path');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#c87941');
                this.setTooltip('Extract a zip/archive file into a destination folder');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['SRC_PATH', 'SRC_NAME', 'DEST_PATH']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.RUN_INSTALLER]) {
        blockly.Blocks[BLOCK_TYPES.RUN_INSTALLER] = {
            init() {
                const pathInput = this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Run Installer')
                    .appendField('Path');
                pathInput.connection?.setShadowState({ type: BLOCK_TYPES.TEXT_COMPOSE });
                const nameInput = this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('File Name');
                nameInput.connection?.setShadowState({ type: BLOCK_TYPES.TEXT_COMPOSE });
                this.appendStatementInput('args')
                    .setCheck('INSTALLER_ARG_ITEM')
                    .appendField('Args');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#c87941');
                this.setTooltip('Run an installer executable (exe/msi) with given arguments');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG]) {
        blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG] = {
            init() {
                this.appendDummyInput().appendField('Arg');
                this.appendValueInput('VALUE_INPUT')
                    .setCheck('String')
                    .appendField('Key')
                    .appendField(new blockly.FieldTextInput('/S'), 'KEY')
                    .appendField('Value');
                this.setPreviousStatement(true, 'INSTALLER_ARG_ITEM');
                this.setNextStatement(true, 'INSTALLER_ARG_ITEM');
                this.setColour('#a0622e');
                this.setTooltip('An installer argument key/value pair (e.g. key: /S, key: /D value: C:\\path)');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                        if (ids.includes(this.id)) {
                            const conn = this.getInput('VALUE_INPUT')?.connection;
                            if (conn && !conn.targetBlock()) {
                                const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                                b.initSvg?.(); b.render?.();
                                if (b.outputConnection) conn.connect(b.outputConnection);
                            }
                        }
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_DELETE) return;

                    const workspaceWithDragState = this.workspace as { isDragging?: () => boolean; };
                    if (workspaceWithDragState.isDragging?.()) return;

                    let topArg: any = this;
                    let parent = topArg.getParent?.() ?? null;

                    while (parent?.type === BLOCK_TYPES.INSTALLER_ARG || parent?.type === BLOCK_TYPES.INSTALLER_ARG_STRING) {
                        topArg = parent;
                        parent = parent.getParent?.() ?? null;
                    }

                    if (parent?.type !== BLOCK_TYPES.RUN_INSTALLER) {
                        this.setWarningText('Installer Arg can only be used inside Run Installer > Args.');
                        return;
                    }

                    this.setWarningText(null);
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG_STRING]) {
        blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG_STRING] = {
            init() {
                this.appendValueInput('VALUE_INPUT')
                    .setCheck('String')
                    .appendField('Arg (string)');
                this.setPreviousStatement(true, 'INSTALLER_ARG_ITEM');
                this.setNextStatement(true, 'INSTALLER_ARG_ITEM');
                this.setColour('#a0622e');
                this.setTooltip('A plain string argument (e.g. /S, /SILENT, /NORESTART)');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                        if (ids.includes(this.id)) {
                            const conn = this.getInput('VALUE_INPUT')?.connection;
                            if (conn && !conn.targetBlock()) {
                                const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                                b.initSvg?.(); b.render?.();
                                if (b.outputConnection) conn.connect(b.outputConnection);
                            }
                        }
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_DELETE) return;

                    const workspaceWithDragState = this.workspace as { isDragging?: () => boolean; };
                    if (workspaceWithDragState.isDragging?.()) return;

                    let topArg: any = this;
                    let parent = topArg.getParent?.() ?? null;

                    while (parent?.type === BLOCK_TYPES.INSTALLER_ARG || parent?.type === BLOCK_TYPES.INSTALLER_ARG_STRING) {
                        topArg = parent;
                        parent = parent.getParent?.() ?? null;
                    }

                    if (parent?.type !== BLOCK_TYPES.RUN_INSTALLER) {
                        this.setWarningText('Installer Arg can only be used inside Run Installer > Args.');
                        return;
                    }

                    this.setWarningText(null);
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.CUSTOM_VAR_FRAME]) {
        blockly.Blocks[BLOCK_TYPES.CUSTOM_VAR_FRAME] = {
            init() {
                this.appendDummyInput()
                    .appendField('\u{1F9E1} Custom Variables');
                this.appendStatementInput('VARS')
                    .setCheck('CUSTOM_VAR_DEF');
                this.setColour('#c96a1a');
                this.setTooltip('Define custom variables for use throughout this script. Variables snap together inside here.');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;

                    const conn = this.getInput('VARS')?.connection;
                    if (!conn || conn.targetBlock()) return;

                    // Auto-create a first define block inside the frame
                    const defineBlock = this.workspace.newBlock(BLOCK_TYPES.DEFINE_CUSTOM_VAR);
                    const textCompose = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                    defineBlock.initSvg?.(); defineBlock.render?.();
                    textCompose.initSvg?.(); textCompose.render?.();
                    const valueConn = defineBlock.getInput('VALUE')?.connection;
                    if (valueConn && textCompose.outputConnection) {
                        valueConn.connect(textCompose.outputConnection);
                    }
                    if (defineBlock.previousConnection) {
                        conn.connect(defineBlock.previousConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.DEFINE_CUSTOM_VAR]) {
        blockly.Blocks[BLOCK_TYPES.DEFINE_CUSTOM_VAR] = {
            init() {
                this.appendDummyInput()
                    .appendField('\u{1F9E1}')
                    .appendField(new blockly.FieldTextInput('MY_VAR'), 'VAR_NAME')
                    .appendField('=');
                this.appendValueInput('VALUE')
                    .setCheck('String');
                this.setInputsInline(true);
                this.setPreviousStatement(true, 'CUSTOM_VAR_DEF');
                this.setNextStatement(true, 'CUSTOM_VAR_DEF');
                this.setColour('#c96a1a');
                this.setTooltip('Define a custom variable. Connect a Text Compose block to build the value.');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    const conn = this.getInput('VALUE')?.connection;
                    if (conn && !conn.targetBlock()) {
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.CUSTOM_VARIABLE]) {
        blockly.Blocks[BLOCK_TYPES.CUSTOM_VARIABLE] = {
            init() {
                const block = this;
                const getOptions = (): [string, string][] => {
                    // Include _pendingVarName so FieldDropdown validation passes during
                    // deserialization (the frame block may not be loaded yet at that point).
                    const pending = (block as any)._pendingVarName as string | undefined;
                    const wsVars: [string, string][] = [];
                    if (block.workspace) {
                        const framedDefines = getFramedDefineBlocks(block.workspace);
                        for (const b of framedDefines) {
                            const n = b.getFieldValue('VAR_NAME')?.trim();
                            if (n) wsVars.push([n, n]);
                        }
                    }
                    // Inject the pending name as a phantom option so setValue doesn't reject it.
                    if (pending && !wsVars.some(([, v]) => v === pending)) {
                        wsVars.unshift([pending, pending]);
                    }
                    return wsVars.length > 0
                        ? wsVars
                        : [['(add a Custom Var frame first)', '__none__'] as [string, string]];
                };
                this.appendDummyInput()
                    .appendField(new blockly.FieldDropdown(getOptions), 'VAR_NAME');
                this.setOutput(true, 'String');
                this.setColour('#c96a1a');
                this.setTooltip('Reference a custom variable defined inside a Custom Var frame.');
                this.setHelpUrl('');
            },
            // Persist the selected var name so it survives workspace reload.
            // During deserialization the frame blocks may not exist yet, so FieldDropdown
            // validation drops the saved value. We stash it here; loadFromJSON restores it
            // after all blocks are fully loaded.
            saveExtraState() {
                return { varName: this.getFieldValue('VAR_NAME') ?? '' };
            },
            loadExtraState(state: any) {
                if (state?.varName) {
                    (this as any)._pendingVarName = state.varName;
                }
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.SET_VARIABLE]) {
        blockly.Blocks[BLOCK_TYPES.SET_VARIABLE] = {
            init() {
                this.appendDummyInput()
                    .appendField('set')
                    .appendField(new blockly.FieldTextInput('MY_VAR'), 'VAR_NAME')
                    .appendField('=');
                this.appendValueInput('VALUE')
                    .setCheck(['String', 'Uint8Array', 'Number', 'BigInt']);
                this.setInputsInline(true);
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#c96a1a');
                this.setTooltip('Set a custom variable. Use "get" to read the value later.');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    const conn = this.getInput('VALUE')?.connection;
                    if (conn && !conn.targetBlock()) {
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GET_VARIABLE]) {
        blockly.Blocks[BLOCK_TYPES.GET_VARIABLE] = {
            init() {
                const block = this;
                const getOptions = (): [string, string][] => {
                    const pending = (block as any)._pendingVarName as string | undefined;
                    const wsVars: [string, string][] = [];
                    if (block.workspace) {
                        const setBlocks = [
                            ...block.workspace.getBlocksByType(BLOCK_TYPES.SET_VARIABLE, false),
                            ...block.workspace.getBlocksByType(BLOCK_TYPES.FOR_INDEX, false),
                        ];
                        for (const b of setBlocks) {
                            const n = b.getFieldValue('VAR_NAME')?.trim();
                            if (n) wsVars.push([n, n]);
                        }
                    }
                    if (pending && !wsVars.some(([, v]) => v === pending)) {
                        wsVars.unshift([pending, pending]);
                    }
                    return wsVars.length > 0
                        ? wsVars
                        : [['(add a Set Variable block first)', '__none__'] as [string, string]];
                };
                this.appendDummyInput()
                    .appendField('get')
                    .appendField(new blockly.FieldDropdown(getOptions), 'VAR_NAME');
                this.setOutput(true, ['String', 'Uint8Array', 'Number', 'BigInt']);
                this.setColour('#c96a1a');
                this.setTooltip('Get the value of a custom variable set earlier in the script.');
                this.setHelpUrl('');
            },
            saveExtraState() {
                return { varName: this.getFieldValue('VAR_NAME') ?? '' };
            },
            loadExtraState(state: any) {
                if (state?.varName) {
                    (this as any)._pendingVarName = state.varName;
                }
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.TEXT_IF_EQUAL]) {
        blockly.Blocks[BLOCK_TYPES.TEXT_IF_EQUAL] = {
            init() {
                this.appendValueInput('LEFT').setCheck('String').appendField('if text');
                this.appendValueInput('RIGHT').setCheck('String').appendField('equals');
                this.appendValueInput('THEN').setCheck('String').appendField('use');
                this.appendValueInput('ELSE').setCheck('String').appendField('otherwise');
                this.setOutput(true, 'String');
                this.setColour('#7d6aaf');
                this.setTooltip('Choose one of two text values based on exact text equality.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.ASSERT_TEXT_LENGTH]) {
        blockly.Blocks[BLOCK_TYPES.ASSERT_TEXT_LENGTH] = {
            init() {
                this.appendValueInput('TEXT').setCheck('String').appendField('require text length');
                this.appendDummyInput().appendField('minimum').appendField(new blockly.FieldNumber(0, 0, Infinity, 1), 'MIN')
                    .appendField('maximum').appendField(new blockly.FieldNumber(11, 0, Infinity, 1), 'MAX');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#7d6aaf');
                this.setTooltip('Stop the script if the text length in UTF-16 code units is outside the specified range.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.FOR_INDEX]) {
        blockly.Blocks[BLOCK_TYPES.FOR_INDEX] = {
            init() {
                this.appendDummyInput().appendField('for index')
                    .appendField(new blockly.FieldTextInput('INDEX', (value: string) => /^[A-Za-z_$][\w$]*$/.test(value) ? value : null), 'VAR_NAME');
                this.appendValueInput('END').setCheck('Number').appendField('from 0 while less than');
                this.appendStatementInput('DO').setCheck('COMMAND').appendField('do');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#7d6aaf');
                this.setTooltip('Repeat with a zero-based index. The index exists only inside this loop.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.ASSIGN_VARIABLE]) {
        blockly.Blocks[BLOCK_TYPES.ASSIGN_VARIABLE] = {
            init() {
                this.appendDummyInput().appendField('update variable')
                    .appendField(new blockly.FieldTextInput('MY_VAR', (value: string) => /^[A-Za-z_$][\w$]*$/.test(value) ? value : null), 'VAR_NAME');
                this.appendValueInput('VALUE').setCheck(['String', 'Uint8Array', 'Number', 'BigInt']).appendField('to');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#c96a1a');
                this.setTooltip('Update an existing variable in this script.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.TEXT_REPLACE_PATTERN]) {
        blockly.Blocks[BLOCK_TYPES.TEXT_REPLACE_PATTERN] = {
            init() {
                this.appendDummyInput().appendField('Replace Text by Pattern');
                this.appendValueInput('TEXT').setCheck('String').appendField('Text');
                this.appendValueInput('PATTERN').setCheck('String').appendField('Pattern');
                this.appendValueInput('REPLACEMENT').setCheck('String').appendField('Replace With');
                this.setInputsInline(false);
                this.setOutput(true, 'String');
                this.setColour('#d7c768');
                this.setTooltip('Replace every match of a regular expression with literal text.');
            },
        };
    }

    const valueBlocks: Array<{ type: string; label: string; inputs: Array<[string, string, string | string[]]>; output: string; colour: string }> = [
        { type: BLOCK_TYPES.TO_BIGINT, label: 'BigInt', inputs: [['VALUE', 'value', ['String', 'Number', 'BigInt']]], output: 'BigInt', colour: '#4772ad' },
        { type: BLOCK_TYPES.BIGINT_AS_UINT_N, label: 'BigInt.asUintN', inputs: [['BITS', 'bits', 'Number'], ['VALUE', 'value', 'BigInt']], output: 'BigInt', colour: '#4772ad' },
        { type: BLOCK_TYPES.NUMBER_TO_STRING, label: 'toString', inputs: [['VALUE', 'value', ['Number', 'BigInt']], ['RADIX', 'radix', 'Number']], output: 'String', colour: '#d7c768' },
        { type: BLOCK_TYPES.TEXT_UPPERCASE, label: 'toUpperCase', inputs: [['TEXT', 'text', 'String']], output: 'String', colour: '#d7c768' },
        { type: BLOCK_TYPES.TEXT_LOWERCASE, label: 'toLowerCase', inputs: [['TEXT', 'text', 'String']], output: 'String', colour: '#d7c768' },
        { type: BLOCK_TYPES.TEXT_PAD_START, label: 'padStart', inputs: [['TEXT', 'text', 'String'], ['LENGTH', 'length', 'Number'], ['PAD', 'fill', 'String']], output: 'String', colour: '#d7c768' },
        { type: BLOCK_TYPES.TEXT_PAD_END, label: 'padEnd', inputs: [['TEXT', 'text', 'String'], ['LENGTH', 'length', 'Number'], ['PAD', 'fill', 'String']], output: 'String', colour: '#d7c768' },
        { type: BLOCK_TYPES.TEXT_LENGTH, label: 'text length', inputs: [['TEXT', 'text', 'String']], output: 'Number', colour: '#d7c768' },
        { type: BLOCK_TYPES.TEXT_CHAR_CODE, label: 'charCodeAt', inputs: [['TEXT', 'text', 'String'], ['INDEX', 'index', 'Number']], output: 'Number', colour: '#d7c768' },
    ];
    for (const definition of valueBlocks) {
        if (blockly.Blocks[definition.type]) continue;
        blockly.Blocks[definition.type] = {
            init() {
                this.appendDummyInput().appendField(definition.label);
                for (const [name, label, check] of definition.inputs) this.appendValueInput(name).setCheck(check).appendField(label);
                this.setOutput(true, definition.output);
                this.setInputsInline(true);
                this.setColour(definition.colour);
                this.setTooltip(definition.label);
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.NUMBER_VALUE]) {
        blockly.Blocks[BLOCK_TYPES.NUMBER_VALUE] = {
            init() {
                this.appendDummyInput().appendField('number').appendField(new blockly.FieldNumber(0), 'VALUE');
                this.setOutput(true, 'Number');
                this.setColour('#4772ad');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.BIGINT_VALUE]) {
        blockly.Blocks[BLOCK_TYPES.BIGINT_VALUE] = {
            init() {
                this.appendDummyInput().appendField('BigInt literal')
                    .appendField(new blockly.FieldTextInput('0', (value: string) => {
                        const trimmed = value.trim();
                        return /^(?:-?\d+|0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+)n?$/.test(trimmed) ? trimmed : null;
                    }), 'VALUE');
                this.setOutput(true, 'BigInt');
                this.setColour('#4772ad');
                this.setTooltip('Exact integer in decimal, hexadecimal, binary, or octal, with an optional n suffix.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.BIGINT_OPERATION]) {
        blockly.Blocks[BLOCK_TYPES.BIGINT_OPERATION] = {
            init() {
                this.appendValueInput('LEFT').setCheck('BigInt').appendField('BigInt');
                this.appendValueInput('RIGHT').setCheck('BigInt')
                    .appendField(new blockly.FieldDropdown([['XOR', '^'], ['AND', '&'], ['OR', '|'], ['multiply', '*'], ['add', '+'], ['subtract', '-']]), 'OP');
                this.setOutput(true, 'BigInt');
                this.setInputsInline(true);
                this.setColour('#4772ad');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.SIGN_BYTES]) {
        blockly.Blocks[BLOCK_TYPES.SIGN_BYTES] = {
            init() {
                this.appendDummyInput()
                    .appendField('sign bytes using')
                    .appendField(new blockly.FieldDropdown([['HMAC-SHA1', 'HMAC-SHA1']]), 'ALGORITHM');
                this.appendValueInput('BYTES').setCheck(['String', 'Uint8Array']).appendField('data');
                this.appendValueInput('KEY_HEX').setCheck('String').appendField('key hex');
                this.setOutput(true, 'String');
                this.setInputsInline(false);
                this.setColour('#168978');
                this.setTooltip('Sign hexadecimal text or a byte array and return the signature as hexadecimal text.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.SHA1_PREFIX]) {
        blockly.Blocks[BLOCK_TYPES.SHA1_PREFIX] = {
            init() {
                this.appendDummyInput().appendField('SHA-1 prefix + data');
                this.appendValueInput('PREFIX').setCheck(['String', 'Uint8Array']).appendField('prefix');
                this.appendValueInput('BYTES').setCheck(['String', 'Uint8Array']).appendField('data');
                this.setOutput(true, 'String');
                this.setInputsInline(false);
                this.setColour('#168978');
                this.setTooltip('Hash prefix bytes followed by data bytes and return a hexadecimal SHA-1 digest. Text inputs must be hexadecimal.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.HEX_TO_BYTES]) {
        blockly.Blocks[BLOCK_TYPES.HEX_TO_BYTES] = {
            init() {
                this.appendValueInput('HEX').setCheck('String').appendField('hex to bytes');
                this.setOutput(true, 'Uint8Array');
                this.setColour('#168978');
                this.setTooltip('Convert hexadecimal text into a Uint8Array.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.TEXT_HASH_48]) {
        blockly.Blocks[BLOCK_TYPES.TEXT_HASH_48] = {
            init() {
                this.appendValueInput('TEXT').setCheck('String').appendField('Text hash (48-bit)');
                this.setOutput(true, 'String');
                this.setColour('#3da882');
                this.setTooltip('Hash text as UTF-16 code units and return 12 uppercase hexadecimal digits.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.TEXT_LITERAL]) {
        blockly.Blocks[BLOCK_TYPES.TEXT_LITERAL] = {
            init() {
                this.appendDummyInput()
                    .appendField('Text')
                    .appendField(new blockly.FieldTextInput(''), 'VALUE');
                this.setOutput(true, 'String');
                this.setColour('#d7c768');
                this.setTooltip('Text literal');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.UTF16LE]) {
        blockly.Blocks[BLOCK_TYPES.UTF16LE] = {
            init() {
                const textInput = this.appendValueInput('TEXT')
                    .setCheck('String')
                    .appendField('UTF-16LE');
                this.setOutput(true, 'String');
                this.setInputsInline(true);
                this.setColour('#6c5292');
                this.setTooltip('Encode text as a UTF-16LE hex string (e.g. for writing into binary/hex files)');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    const conn = this.getInput('TEXT')?.connection;
                    if (!conn || conn.targetBlock()) return;
                    const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                    b.initSvg?.(); b.render?.();
                    if (b.outputConnection) conn.connect(b.outputConnection);
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.ANSI_ENCODE]) {
        blockly.Blocks[BLOCK_TYPES.ANSI_ENCODE] = {
            init() {
                const textInput = this.appendValueInput('TEXT')
                    .setCheck('String')
                    .appendField('ANSI');
                this.setOutput(true, 'String');
                this.setInputsInline(true);
                this.setColour('#6c5292');
                this.setTooltip('Encode text as an ANSI hex string (e.g. for writing into binary/hex files)');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    const conn = this.getInput('TEXT')?.connection;
                    if (!conn || conn.targetBlock()) return;
                    const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                    b.initSvg?.(); b.render?.();
                    if (b.outputConnection) conn.connect(b.outputConnection);
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.FIND_REPLACE_IN_FILE]) {
        blockly.Blocks[BLOCK_TYPES.FIND_REPLACE_IN_FILE] = {
            init() {
                this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Find & Replace in File')
                    .appendField('Path');
                this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('File Name');
                this.appendValueInput('FIND')
                    .setCheck('String')
                    .appendField('Find');
                this.appendValueInput('REPLACE')
                    .setCheck('String')
                    .appendField('Replace With');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Find and replace text inside a file');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    for (const inputName of ['PATH', 'NAME', 'FIND', 'REPLACE']) {
                        const conn = this.getInput(inputName)?.connection;
                        if (!conn || conn.targetBlock()) continue;
                        const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                        b.initSvg?.(); b.render?.();
                        if (b.outputConnection) conn.connect(b.outputConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.SET_INI_VALUE]) {
        blockly.Blocks[BLOCK_TYPES.SET_INI_VALUE] = {
            init() {
                this.appendDummyInput().appendField('Update INI File');
                this.appendValueInput('PATH').setCheck('String').appendField('Folder');
                this.appendValueInput('NAME').setCheck('String').appendField('File Name');
                this.appendDummyInput()
                    .appendField('Section').appendField(new blockly.FieldTextInput(''), 'SECTION');
                this.appendDummyInput()
                    .appendField('Setting Key').appendField(new blockly.FieldTextInput(''), 'KEY');
                this.appendValueInput('VALUE').setCheck('String').appendField('New Value');
                this.setInputsInline(false);
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Replace the value of an existing setting in a desktop game’s INI file. Enter the section without brackets and the key without the equals sign. An empty new value keeps the current setting.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.SET_GVAS_NAME]) {
        blockly.Blocks[BLOCK_TYPES.SET_GVAS_NAME] = {
            init() {
                this.appendDummyInput().appendField('Set Unreal Save Name');
                this.appendValueInput('FILE').setCheck('String').appendField('Local AppData File');
                for (const [id, label] of [
                    ['SAVE_CLASS', 'Save Class'],
                    ['PROPERTY', 'Struct Property'],
                    ['STRUCT_TYPE', 'Struct Type'],
                    ['FIELD', 'Name Field'],
                ]) {
                    this.appendDummyInput().appendField(label).appendField(new blockly.FieldTextInput(''), id);
                }
                this.appendValueInput('TEMPLATE').setCheck('String').appendField('Empty Save (Base64)');
                this.appendValueInput('VALUE').setCheck('String').appendField('New Name');
                this.setInputsInline(false);
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Update a name property in a UE4 SaveGame. Use the empty save template only when the file is absent. An empty name leaves the file unchanged.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.FIND_SUBFOLDER]) {
        blockly.Blocks[BLOCK_TYPES.FIND_SUBFOLDER] = {
            init() {
                this.appendDummyInput().appendField('Find Matching Subfolder');
                this.appendValueInput('DIRECTORY').setCheck('String').appendField('Parent Folder');
                this.appendValueInput('PATTERN').setCheck('String').appendField('Folder Name Pattern');
                this.appendStatementInput('FILES').setCheck(BLOCK_TYPES.LINE).appendField('Required File Names');
                this.setInputsInline(false);
                this.setOutput(true, 'String');
                this.setColour('#5b93d4');
                this.setTooltip('Return the name of the only matching subfolder. The parent is relative to the game installation. The folder name pattern is a regular expression. In file names, * stands for the subfolder name.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.APPEND_FILE]) {
        blockly.Blocks[BLOCK_TYPES.APPEND_FILE] = {
            init() {
                this.appendValueInput('PATH')
                    .setCheck('String')
                    .appendField('Append to File')
                    .appendField('Path');
                this.appendValueInput('NAME')
                    .setCheck('String')
                    .appendField('File Name');
                this.appendStatementInput('LINES')
                    .setCheck(BLOCK_TYPES.LINE)
                    .appendField('Lines');

                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Append lines to an existing file');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) {
                        return;
                    }

                    const relevantEvent =
                        event?.type === blockly.Events.BLOCK_CREATE ||
                        event?.type === blockly.Events.FINISHED_LOADING;

                    if (!relevantEvent) {
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const createdIds = Array.isArray(event.ids)
                            ? event.ids
                            : event.blockId
                                ? [event.blockId]
                                : [];

                        if (!createdIds.includes(this.id)) {
                            return;
                        }

                        for (const inputName of ['PATH', 'NAME']) {
                            const conn = this.getInput(inputName)?.connection;
                            if (!conn || conn.targetBlock()) continue;
                            const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                            b.initSvg?.(); b.render?.();
                            if (b.outputConnection) conn.connect(b.outputConnection);
                        }
                    }

                    const linesConnection = this.getInput('LINES')?.connection;

                    if (!linesConnection || linesConnection.targetBlock()) {
                        return;
                    }

                    const lineBlock = this.workspace.newBlock(BLOCK_TYPES.LINE);
                    lineBlock.initSvg?.();
                    lineBlock.render?.();

                    if (lineBlock.previousConnection) {
                        linesConnection.connect(lineBlock.previousConnection);
                    }
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG]) {
        blockly.Blocks[BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG] = {
            init() {
                const getConfigOptions = () => {
                    if (getWorkspaceServerContext(this.workspace)) return serverContextOptions(this, 'CONFIG_NAME');
                    return _serverConfigs.length > 0
                        ? _serverConfigs.map((c) => [c.name, c.name] as [string, string])
                        : [['(no configs uploaded)', '__none__'] as [string, string]];
                };
                this.appendDummyInput()
                    .appendField('Download Config')
                    .appendField(
                        new ServerContextDropdown(getConfigOptions),
                        'CONFIG_NAME',
                    );
                this.appendValueInput('DEST_PATH')
                    .setCheck('String')
                    .appendField('To Path');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#e8913a');
                this.setTooltip('Download a server config file to a destination path. The file is saved using the config name.');
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) return;
                    if (event?.type !== blockly.Events.BLOCK_CREATE) return;
                    const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                    if (!ids.includes(this.id)) return;
                    const conn = this.getInput('DEST_PATH')?.connection;
                    if (!conn || conn.targetBlock()) return;
                    const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                    b.initSvg?.(); b.render?.();
                    if (b.outputConnection) conn.connect(b.outputConnection);
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.DOWNLOAD_LIBRARY_FILE]) {
        blockly.Blocks[BLOCK_TYPES.DOWNLOAD_LIBRARY_FILE] = {
            init() {
                this.appendDummyInput()
                    .appendField('Download File')
                    .appendField(new ServerContextDropdown(() => serverContextOptions(this, 'LIBRARY_FILE_ID')), 'LIBRARY_FILE_ID');
                this.appendValueInput('DEST_PATH').setCheck('String').appendField('To Folder');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#5b93d4');
                this.setTooltip('Download an attached library ZIP using its original filename. Leave the folder blank to download to the server install folder.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GET_CONFIG_VALUE]) {
        blockly.Blocks[BLOCK_TYPES.GET_CONFIG_VALUE] = {
            init() {
                this.appendDummyInput()
                    .appendField('get')
                    .appendField(new ServerContextDropdown(() => serverContextOptions(this, 'CONFIG_KEY')), 'CONFIG_KEY');
                this.setOutput(true);
                this.setColour('#e8913a');
                this.setTooltip('Read a saved server configuration value at runtime. This is not a script-local variable. Define keys in Server Configuration Fields.');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.LINE]) {
        blockly.Blocks[BLOCK_TYPES.LINE] = {
            init() {
                const valueInput = this.appendValueInput('VALUE_INPUT')
                    .setCheck('String')
                    .appendField('Line');

                this.setPreviousStatement(true, BLOCK_TYPES.LINE);
                this.setNextStatement(true, BLOCK_TYPES.LINE);
                this.setInputsInline(true);
                this.setColour('#3d6fa8');
                this.setTooltip(
                    'Single line of text/variables. Drag in a Text Compose block to combine multiple parts.',
                );
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) {
                        return;
                    }

                    if (event?.type === blockly.Events.BLOCK_CREATE) {
                        const ids = Array.isArray(event.ids) ? event.ids : event.blockId ? [event.blockId] : [];
                        if (ids.includes(this.id)) {
                            const conn = this.getInput('VALUE_INPUT')?.connection;
                            if (conn && !conn.targetBlock()) {
                                const b = this.workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE);
                                b.initSvg?.(); b.render?.();
                                if (b.outputConnection) conn.connect(b.outputConnection);
                            }
                        }
                    }

                    if (event?.type === blockly.Events.BLOCK_DELETE) {
                        return;
                    }

                    const workspaceWithDragState = this.workspace as {
                        isDragging?: () => boolean;
                    };

                    if (workspaceWithDragState.isDragging?.()) {
                        return;
                    }

                    let topLine: any = this;
                    let parent = topLine.getParent?.() ?? null;

                    while (parent?.type === BLOCK_TYPES.LINE) {
                        topLine = parent;
                        parent = parent.getParent?.() ?? null;
                    }

                    if (parent?.type !== BLOCK_TYPES.CREATE_FILE && parent?.type !== BLOCK_TYPES.APPEND_FILE) {
                        this.setWarningText(
                            'Line can only be used inside Create File > Lines or Append to File > Lines.',
                        );
                        return;
                    }

                    const firstLine = parent.getInputTargetBlock?.('LINES') ?? null;
                    let cursor = firstLine;

                    while (cursor) {
                        if (cursor === topLine) {
                            this.setWarningText(null);
                            return;
                        }

                        cursor = cursor.getNextBlock?.() ?? null;
                    }

                    if (!firstLine && this === topLine) {
                        this.setWarningText(null);
                        return;
                    }

                    this.setWarningText(
                        'Line can only be used inside Create File > Lines.',
                    );
                });
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE]) {
        blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE] = {
            init() {
                this.itemCount_ = 1;
                this.updateShape_();

                const mutatorIconCtor = (blockly as any).icons?.MutatorIcon;
                if (mutatorIconCtor) {
                    this.setMutator(
                        new mutatorIconCtor([BLOCK_TYPES.TEXT_COMPOSE_ITEM], this),
                    );
                } else if ((blockly as any).Mutator) {
                    this.setMutator(
                        new (blockly as any).Mutator([BLOCK_TYPES.TEXT_COMPOSE_ITEM]),
                    );
                }

                this.setOutput(true, 'String');
                this.setInputsInline(true);
                this.setColour('#d7c768');
                this.setTooltip(
                    'Compose text from multiple parts. Use the cog to add more parts where you can drag in variables.',
                );
                this.setHelpUrl('');

                this.setOnChange((event: any) => {
                    if (!this.workspace || this.isInFlyout) {
                        return;
                    }

                    if (
                        event?.type !== blockly.Events.BLOCK_MOVE &&
                        event?.type !== blockly.Events.BLOCK_CREATE
                    ) {
                        return;
                    }

                    const inputNames = ['VALUE_INPUT'];
                    for (let i = 1; i < this.itemCount_; i++) {
                        inputNames.push(`VALUE_INPUT_${i}`);
                    }

                    for (const name of inputNames) {
                        const target = this.getInputTargetBlock(name);
                        if (target && target.type === BLOCK_TYPES.TEXT_COMPOSE) {
                            target.unplug(true);
                            target.bumpNeighbours();
                        }
                    }
                });
            },

            saveExtraState() {
                return {
                    itemCount: this.itemCount_,
                };
            },

            loadExtraState(state: any) {
                this.itemCount_ = Math.max(1, Number(state?.itemCount ?? 1));
                this.updateShape_();
            },

            mutationToDom() {
                const container = blockly.utils.xml.createElement('mutation');
                container.setAttribute('items', String(this.itemCount_));
                return container;
            },

            domToMutation(xmlElement: Element) {
                const itemCount = Number(xmlElement.getAttribute('items'));
                this.itemCount_ = Math.max(1, Number.isFinite(itemCount) ? itemCount : 1);
                this.updateShape_();
            },

            decompose(workspace: any) {
                const containerBlock = workspace.newBlock(
                    BLOCK_TYPES.TEXT_COMPOSE_CONTAINER,
                );
                containerBlock.initSvg?.();

                let connection = containerBlock.getInput('STACK')?.connection ?? null;
                for (let i = 1; i < this.itemCount_; i += 1) {
                    const itemBlock = workspace.newBlock(BLOCK_TYPES.TEXT_COMPOSE_ITEM);
                    itemBlock.initSvg?.();
                    if (connection && itemBlock.previousConnection) {
                        connection.connect(itemBlock.previousConnection);
                    }
                    connection = itemBlock.nextConnection;
                }

                return containerBlock;
            },

            compose(containerBlock: any) {
                let itemBlock = containerBlock.getInputTargetBlock('STACK');
                const valueConnections: any[] = [];

                while (itemBlock) {
                    valueConnections.push(itemBlock.valueConnection_ || null);
                    itemBlock = itemBlock.getNextBlock();
                }

                while (this.itemCount_ > valueConnections.length + 1) {
                    const inputName = `VALUE_INPUT_${this.itemCount_ - 1}`;
                    this.removeInputWithConnectedBlock_(inputName);
                    this.itemCount_ -= 1;
                }

                this.itemCount_ = Math.max(1, valueConnections.length + 1);
                this.updateShape_();

                for (let i = 0; i < valueConnections.length; i += 1) {
                    const connection = valueConnections[i];
                    if (!connection) {
                        continue;
                    }

                    const input = this.getInput(`VALUE_INPUT_${i + 1}`);
                    if (input?.connection && !input.connection.targetConnection) {
                        input.connection.connect(connection);
                    }
                }
            },

            saveConnections(containerBlock: any) {
                let itemBlock = containerBlock.getInputTargetBlock('STACK');
                let index = 1;

                while (itemBlock) {
                    const input = this.getInput(`VALUE_INPUT_${index}`);
                    itemBlock.valueConnection_ = input?.connection?.targetConnection || null;
                    index += 1;
                    itemBlock = itemBlock.getNextBlock();
                }
            },

            updateShape_() {
                if (!this.getInput('VALUE_INPUT')) {
                    const valueInput = this.appendValueInput('VALUE_INPUT')
                        .appendField('Text');
                    valueInput.connection?.setShadowState({
                        type: BLOCK_TYPES.TEXT_LITERAL,
                    });
                }

                for (let i = 1; i < this.itemCount_; i += 1) {
                    const inputName = `VALUE_INPUT_${i}`;
                    if (!this.getInput(inputName)) {
                        const valueInput = this.appendValueInput(inputName)
                            .appendField('+');
                        valueInput.connection?.setShadowState({
                            type: BLOCK_TYPES.TEXT_LITERAL,
                        });
                    }
                }

                let index = this.itemCount_;
                while (this.getInput(`VALUE_INPUT_${index}`)) {
                    this.removeInputWithConnectedBlock_(`VALUE_INPUT_${index}`);
                    index += 1;
                }
            },

            removeInputWithConnectedBlock_(inputName: string) {
                const input = this.getInput(inputName);
                const targetBlock = input?.connection?.targetBlock?.();

                if (targetBlock) {
                    targetBlock.dispose(true);
                }

                if (this.getInput(inputName)) {
                    this.removeInput(inputName);
                }
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_CONTAINER]) {
        blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_CONTAINER] = {
            init() {
                this.appendDummyInput().appendField('Text parts');
                this.appendStatementInput('STACK');
                this.setColour('#d7c768');
                this.contextMenu = false;
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_ITEM]) {
        blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_ITEM] = {
            init() {
                this.appendDummyInput().appendField('part');
                this.setPreviousStatement(true);
                this.setNextStatement(true);
                this.setColour('#d7c768');
                this.contextMenu = false;
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GET_OR_START_SERVER]) {
        blockly.Blocks[BLOCK_TYPES.GET_OR_START_SERVER] = {
            init() {
                this.appendDummyInput().appendField('Get or Start Server');
                this.appendStatementInput('DO')
                    .setCheck('COMMAND')
                    .appendField('then');
                this.appendStatementInput('FALLBACK')
                    .setCheck('COMMAND')
                    .appendField('fallback');
                this.setPreviousStatement(true, 'COMMAND');
                this.setNextStatement(true, 'COMMAND');
                this.setColour('#7566c2');
                this.setTooltip('Calls the LanNexus API to get or start the game server. If a server is returned, runs the blocks in “then”. If no server is available (e.g. no agents online) or an error occurs, runs the blocks in “fallback”.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_SERVER_IP]) {
        blockly.Blocks[BLOCK_TYPES.GAME_SERVER_IP] = {
            init() {
                this.appendDummyInput().appendField('game server ip');
                this.setOutput(true, 'String');
                this.setColour('#7566c2');
                this.setTooltip('The IP address of the game server — filled in automatically after Get or Start Server completes.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_SERVER_PORT]) {
        blockly.Blocks[BLOCK_TYPES.GAME_SERVER_PORT] = {
            init() {
                this.appendDummyInput().appendField('game server port');
                this.setOutput(true, 'String');
                this.setColour('#7566c2');
                this.setTooltip('The port of the game server — filled in automatically after Get or Start Server completes.');
                this.setHelpUrl('');
            },
        };
    }

    if (!blockly.Blocks[BLOCK_TYPES.GAME_SERVER_ADDRESS]) {
        blockly.Blocks[BLOCK_TYPES.GAME_SERVER_ADDRESS] = {
            init() {
                this.appendDummyInput().appendField('game server address');
                this.setOutput(true, 'String');
                this.setColour('#7566c2');
                this.setTooltip('The game server address in ip:port format — filled in automatically after Get or Start Server completes.');
                this.setHelpUrl('');
            },
        };
    }

};

export const registerGenerators = (Blockly: any) => {
    const jsGenerator = getJavaScriptGenerator(Blockly);

    if (!jsGenerator) {
        throw new Error('Blockly JavaScript generator is not available.');
    }

    const register = (type: string, handler: any) => {
        if (jsGenerator.forBlock) {
            jsGenerator.forBlock[type] = handler;
        }

        jsGenerator[type] = handler;
    };

    const input = (block: Blockly.Block, name: string, fallback = '""') =>
        jsGenerator.valueToCode(block, name, jsGenerator.ORDER_NONE) || fallback;
    const expression = (code: string) => [code, jsGenerator.ORDER_ATOMIC];
    register('server_join_link', () => expression('(gameServerJoinLink || (() => { throw new Error("The selected server did not provide a join link"); })())'));
    register('launch_argument', () => '');
    register('read_server_text', (block: Blockly.Block) =>
        expression(`(await readServerText(${input(block, 'FILE')}))`));
    register('http_request_json', (block: Blockly.Block) =>
        expression(`(await httpRequestJson(${JSON.stringify(block.getFieldValue('METHOD'))}, ${input(block, 'URL')}, ${input(block, 'TOKEN')}, ${input(block, 'BODY', 'undefined')}))`));
    register('json_text_body', (block: Blockly.Block) =>
        expression(`({[${JSON.stringify(block.getFieldValue('KEY'))}]: ${input(block, 'VALUE')}})`));
    register('json_text_at_path', (block: Blockly.Block) =>
        expression(`jsonTextAtPath(${input(block, 'OBJECT', 'undefined')}, ${JSON.stringify(block.getFieldValue('PATH'))})`));
    register('discard_json', (block: Blockly.Block) =>
        `void ${input(block, 'OBJECT', 'undefined')};\n`);
    register('return_join_link', (block: Blockly.Block) =>
        `return serverJoinLinkResult(${input(block, 'LINK')});\n`);

    const toTemplateLiteral = (value: string) => {
        const tokenPattern = /\{\{\s*([^{}]+?)\s*\}\}/g;
        let cursor = 0;
        const parts: string[] = [];
        let match: RegExpExecArray | null = tokenPattern.exec(value);

        while (match) {
            const literal = value.slice(cursor, match.index);
            const escapedLiteral = literal
                .replace(/\\/g, '\\\\')
                .replace(/`/g, '\\`')
                .replace(/\$\{/g, '\\${');
            parts.push(escapedLiteral);
            parts.push(`\${${match[1].trim()}}`);
            cursor = match.index + match[0].length;
            match = tokenPattern.exec(value);
        }

        const tail = value.slice(cursor);
        const escapedTail = tail
            .replace(/\\/g, '\\\\')
            .replace(/`/g, '\\`')
            .replace(/\$\{/g, '\\${');
        parts.push(escapedTail);

        return `\`${parts.join('')}\``;
    };

    const lineVariableTypes = new Set([
        BLOCK_TYPES.GAME_EXE,
        BLOCK_TYPES.USERNAME,
        BLOCK_TYPES.GAME_ID,
        BLOCK_TYPES.GAME_NAME,
        BLOCK_TYPES.INSTALL_PATH,
        BLOCK_TYPES.GAME_TYPE,
        BLOCK_TYPES.GAME_KEY,
        BLOCK_TYPES.QUERY_PORT,
        BLOCK_TYPES.RECON_PORT,
        BLOCK_TYPES.RECON_PASS,
        // CUSTOM_VARIABLE is intentionally excluded: its generator returns a quoted
        // string literal, so toTemplateSegment() inlines it directly without ${...}.
    ]);

    const toInterpolatedTemplateLiteral = (expression: string) => {
        const escapedExpression = expression.replace(/`/g, '\\`');
        return `\`\${${escapedExpression}}\``;
    };

    const toTemplateSegment = (code: string) => {
        const trimmedCode = code.trim();

        if (trimmedCode.startsWith('`') && trimmedCode.endsWith('`')) {
            return trimmedCode.slice(1, -1);
        }

        if (
            (trimmedCode.startsWith('"') && trimmedCode.endsWith('"')) ||
            (trimmedCode.startsWith("'") && trimmedCode.endsWith("'"))
        ) {
            const quote = trimmedCode[0];
            const inner = trimmedCode.slice(1, -1);
            if (quote === '"') {
                return inner
                    .replace(/\\`/g, '`')
                    .replace(/\\\$/g, '$')
                    .replace(/\\\\/g, '\\');
            }

            return inner
                .replace(/\\'/g, "'")
                .replace(/\\`/g, '`')
                .replace(/\\\$/g, '$')
                .replace(/\\\\/g, '\\');
        }

        return `\${${trimmedCode}}`;
    };

    const mergeAsTemplateLiteral = (parts: string[]) => {
        const merged = parts.map((part) => toTemplateSegment(part)).join('');
        return `\`${merged}\``;
    };

    register(BLOCK_TYPES.START, () => {
        return '';
    });

    register(BLOCK_TYPES.RUN, (block: any) => {
        const gameExe =
            jsGenerator.valueToCode(block, 'gameEXE', jsGenerator.ORDER_NONE) ||
            '""';
        const params: string[] = [];
        const args: string[] = [];
        const rawParamParts: string[] = [];
        let hasEqualsPair = false;
        let hasPositional = false;
        let pairBlock = block.getInputTargetBlock('launchParams');

        while (pairBlock) {
            if (pairBlock.type === BLOCK_TYPES.KEY_VALUE_PAIR) {
                const key: string = pairBlock.getFieldValue('KEY') ?? '';
                const escapedKey = key.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                const valueCode =
                    jsGenerator.valueToCode(
                        pairBlock,
                        'VALUE_INPUT',
                        jsGenerator.ORDER_NONE,
                    ) || toTemplateLiteral('');
                params.push(`"${escapedKey}": ${valueCode}`);
                args.push(...key.trim().split(/\s+/).filter(Boolean).map(part => JSON.stringify(part)));
                args.push(`...[${valueCode}].filter(value => value !== "")`);

                if (rawParamParts.length) rawParamParts.push(toTemplateLiteral(' '));
                rawParamParts.push(
                    mergeAsTemplateLiteral([
                        toTemplateLiteral(key),
                        toTemplateLiteral(' '),
                        valueCode,
                    ]),
                );
            }

            if (pairBlock.type === BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR) {
                hasEqualsPair = true;
                const key = pairBlock.getFieldValue('KEY') ?? '';
                const valueCode =
                    jsGenerator.valueToCode(
                        pairBlock,
                        'VALUE_INPUT',
                        jsGenerator.ORDER_NONE,
                    ) || toTemplateLiteral('');
                args.push(`(${JSON.stringify(`${key}=`)} + ${valueCode})`);

                if (rawParamParts.length) rawParamParts.push(toTemplateLiteral(' '));
                rawParamParts.push(
                    mergeAsTemplateLiteral([
                        toTemplateLiteral(key),
                        toTemplateLiteral('='),
                        valueCode,
                    ]),
                );
            }

            if (pairBlock.type === 'launch_argument') {
                hasPositional = true;
                args.push(input(pairBlock, 'VALUE'));
            }
            pairBlock = pairBlock.getNextBlock?.() ?? null;
        }

        if (hasPositional) return `await run(${gameExe}, [${args.join(', ')}], {literalArguments: true});\n`;

        // If the user needs key=value style args, generate a raw params string.
        // This keeps backward compatibility for existing scripts that only use
        // the key/value object form.
        if (hasEqualsPair) {
            const launchParams = rawParamParts.length
                ? mergeAsTemplateLiteral(rawParamParts)
                : '""';
            return `await run(${gameExe}, ${launchParams});\n`;
        }

        const launchParams = `{${params.join(', ')}}`;

        return `await run(${gameExe}, ${launchParams});\n`;
    });

    register(BLOCK_TYPES.RUN_COMMAND, (block: any) => {
        const command =
            jsGenerator.valueToCode(block, 'COMMAND', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const cwd =
            jsGenerator.valueToCode(block, 'CWD', jsGenerator.ORDER_ATOMIC) ||
            '""';

        // Run commands in their own window/detached from the agent process.
        // Agent runtimes that don't support the options argument will ignore it.
        return `await runCommand(${command}, ${cwd}, { newWindow: true, detached: true });\n`;
    });

    register(BLOCK_TYPES.CREATE_FOLDER, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await createFolder(${path}, ${name});\n`;
    });

    register(BLOCK_TYPES.CREATE_FILE, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        const lines: string[] = [];
        let lineBlock = block.getInputTargetBlock('LINES');

        while (lineBlock) {
            if (lineBlock.type === BLOCK_TYPES.LINE) {
                const lineCode =
                    jsGenerator.valueToCode(lineBlock, 'VALUE_INPUT', jsGenerator.ORDER_NONE) ||
                    toTemplateLiteral('');
                lines.push(lineCode);
            }

            lineBlock = lineBlock.getNextBlock?.() ?? null;
        }

        return `await createFile(${path}, ${name}, [${lines.join(', ')}]);\n`;
    });

    const generateHexFile = (block: any, dynamic: boolean) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const bufferSize = dynamic
            ? jsGenerator.valueToCode(block, 'SIZE', jsGenerator.ORDER_NONE) || '0'
            : Number(block.getFieldValue('BUFFER_SIZE') ?? 65536);

        const sections: string[] = [];
        let sectionBlock = block.getInputTargetBlock('SECTIONS');

        while (sectionBlock) {
            if (sectionBlock.type === BLOCK_TYPES.HEX_SECTION) {
                const address =
                    jsGenerator.valueToCode(sectionBlock, 'ADDRESS', jsGenerator.ORDER_ATOMIC) ||
                    '"0x0000"';
                const data =
                    jsGenerator.valueToCode(sectionBlock, 'DATA', jsGenerator.ORDER_ATOMIC) ||
                    '""';
                sections.push(`{address: ${address}, data: ${data}}`);
            }
            sectionBlock = sectionBlock.getNextBlock?.() ?? null;
        }

        return `await createHexFile(${path}, ${name}, ${bufferSize}, [${sections.join(', ')}]);\n`;
    };
    register(BLOCK_TYPES.CREATE_HEX_FILE, (block: any) => generateHexFile(block, false));
    register(BLOCK_TYPES.CREATE_HEX_FILE_DYNAMIC, (block: any) => generateHexFile(block, true));
    register(BLOCK_TYPES.HEX_BYTE_LENGTH, (block: any) => {
        const hex = jsGenerator.valueToCode(block, 'HEX', jsGenerator.ORDER_NONE) || '""';
        return [`((hex) => { if (typeof hex !== "string" || !/^(?:[a-f\\d]{2})*$/i.test(hex)) throw new Error("Invalid hexadecimal data"); return hex.length / 2; })(${hex})`, jsGenerator.ORDER_FUNCTION_CALL];
    });

    register(BLOCK_TYPES.HEX_SECTION, () => {
        return '';
    });

    register(BLOCK_TYPES.REMOVE_FOLDER, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await removeFolder(${path}, ${name});\n`;
    });

    register(BLOCK_TYPES.REMOVE_FILE, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await removeFile(${path}, ${name});\n`;
    });

    register(BLOCK_TYPES.COPY_FILE, (block: any) => {
        const srcPath =
            jsGenerator.valueToCode(block, 'SRC_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const srcName =
            jsGenerator.valueToCode(block, 'SRC_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destPath =
            jsGenerator.valueToCode(block, 'DEST_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destName =
            jsGenerator.valueToCode(block, 'DEST_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await copyFile(${srcPath}, ${srcName}, ${destPath}, ${destName});\n`;
    });

    register(BLOCK_TYPES.COPY_FOLDER, (block: any) => {
        const srcPath =
            jsGenerator.valueToCode(block, 'SRC_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const srcName =
            jsGenerator.valueToCode(block, 'SRC_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destPath =
            jsGenerator.valueToCode(block, 'DEST_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destName =
            jsGenerator.valueToCode(block, 'DEST_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await copyFolder(${srcPath}, ${srcName}, ${destPath}, ${destName});\n`;
    });

    register(BLOCK_TYPES.MOVE_FILE, (block: any) => {
        const srcPath =
            jsGenerator.valueToCode(block, 'SRC_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const srcName =
            jsGenerator.valueToCode(block, 'SRC_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destPath =
            jsGenerator.valueToCode(block, 'DEST_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destName =
            jsGenerator.valueToCode(block, 'DEST_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await moveFile(${srcPath}, ${srcName}, ${destPath}, ${destName});\n`;
    });

    register(BLOCK_TYPES.MOVE_FOLDER, (block: any) => {
        const srcPath =
            jsGenerator.valueToCode(block, 'SRC_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const srcName =
            jsGenerator.valueToCode(block, 'SRC_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destPath =
            jsGenerator.valueToCode(block, 'DEST_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destName =
            jsGenerator.valueToCode(block, 'DEST_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await moveFolder(${srcPath}, ${srcName}, ${destPath}, ${destName});\n`;
    });

    register(BLOCK_TYPES.GAME_EXE, () => {
        return ['executable', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.USERNAME, () => {
        return ['username', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.PORT, () => {
        return ['port', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.MAX_PLAYERS, () => {
        return ['maxPlayers', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.IP, () => {
        return ['ipAddress', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.KEY_VALUE_PAIR, () => {
        return '';
    });

    register(BLOCK_TYPES.GAME_ID, () => {
        return ['id', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.GAME_NAME, () => {
        return ['name', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.INSTALL_PATH, () => {
        return ['installPath', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.GAME_KEY, () => {
        return ['gameKey', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.QUERY_PORT, () => {
        return ['queryPort', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.RECON_PORT, () => {
        return ['reconPort', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.RECON_PASS, () => {
        return ['reconPassword', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.EDIT_REGISTRY, (block: any) => {
        const hkey = JSON.stringify(block.getFieldValue('HKEY') ?? '');
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const data =
            jsGenerator.valueToCode(block, 'DATA', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await updateRegistry(${hkey}, ${path}, ${name},${data});\n`;
    });

    register(BLOCK_TYPES.DELETE_REGISTRY, (block: any) => {
        const hkey = JSON.stringify(block.getFieldValue('HKEY') ?? '');
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await deleteRegistry(${hkey}, ${path}, ${name});\n`;
    });

    register(BLOCK_TYPES.TEXT_LITERAL, (block: any) => {
        const value = block.getFieldValue('VALUE') ?? '';
        return [toTemplateLiteral(value), jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.TEXT_COMPOSE, (block: any) => {
        const parts: string[] = [];

        const getPartCode = (ownerBlock: any, inputName: string, fallback: string) => {
            const targetBlock = ownerBlock.getInputTargetBlock?.(inputName) ?? null;
            const rawCode =
                jsGenerator.valueToCode(ownerBlock, inputName, jsGenerator.ORDER_NONE) ||
                fallback;

            if (targetBlock && lineVariableTypes.has(targetBlock.type)) {
                return toInterpolatedTemplateLiteral(rawCode);
            }

            return rawCode;
        };

        const baseValueCode = getPartCode(block, 'VALUE_INPUT', toTemplateLiteral(''));
        parts.push(baseValueCode);

        for (let i = 1; ; i += 1) {
            const inputName = `VALUE_INPUT_${i}`;
            if (!block.getInput?.(inputName)) {
                break;
            }

            const partCode = getPartCode(block, inputName, toTemplateLiteral(''));
            parts.push(partCode);
        }

        return [mergeAsTemplateLiteral(parts), jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.LINE, () => {
        return '';
    });

    register(BLOCK_TYPES.FIND_REPLACE_IN_FILE, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const find =
            jsGenerator.valueToCode(block, 'FIND', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const replace =
            jsGenerator.valueToCode(block, 'REPLACE', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await findReplaceInFile(${path}, ${name}, ${find}, ${replace});
`;
    });

    register(BLOCK_TYPES.SET_INI_VALUE, (block: any) => {
        const path = expressionInput(block, 'PATH', '""');
        const name = expressionInput(block, 'NAME', '""');
        const section = JSON.stringify(block.getFieldValue('SECTION'));
        const key = JSON.stringify(block.getFieldValue('KEY'));
        const value = expressionInput(block, 'VALUE', '""');
        // Desktop builds without this helper can still run the rest of the script.
        return `if (typeof setIniValue === "function") {
  await setIniValue(
    ${path},
    ${name},
    ${section},
    ${key},
    ${value}
  );
}
`;
    });

    register(BLOCK_TYPES.SET_GVAS_NAME, (block: any) => {
        const file = expressionInput(block, 'FILE', '""');
        const template = expressionInput(block, 'TEMPLATE', '""');
        const fields = ['SAVE_CLASS', 'PROPERTY', 'STRUCT_TYPE', 'FIELD']
            .map((field) => JSON.stringify(block.getFieldValue(field)));
        const value = expressionInput(block, 'VALUE', '""');
        return `if (typeof setGvasName === "function") {
  try {
    await setGvasName(${file}, ${template}, ${fields.join(', ')}, ${value});
  } catch (error) {
    console.warn(String(error));
  }
}
`;
    });

    register(BLOCK_TYPES.FIND_SUBFOLDER, (block: any) => {
        const directory = expressionInput(block, 'DIRECTORY', '""');
        const pattern = expressionInput(block, 'PATTERN', '""');
        const files: string[] = [];
        let line = block.getInputTargetBlock('FILES');
        while (line?.type === BLOCK_TYPES.LINE) {
            files.push(expressionInput(line, 'VALUE_INPUT', '""'));
            line = line.getNextBlock();
        }
        return [`(await findSubfolder(installPath, ${directory}, ${pattern}, [${files.join(', ')}]))`, jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.APPEND_FILE, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        const lines: string[] = [];
        let lineBlock = block.getInputTargetBlock('LINES');

        while (lineBlock) {
            if (lineBlock.type === BLOCK_TYPES.LINE) {
                const lineCode =
                    jsGenerator.valueToCode(lineBlock, 'VALUE_INPUT', jsGenerator.ORDER_NONE) ||
                    toTemplateLiteral('');
                lines.push(lineCode);
            }

            lineBlock = lineBlock.getNextBlock?.() ?? null;
        }

        return `await appendFile(${path}, ${name}, [${lines.join(', ')}]);\n`;
    });

    register(BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG, (block: any) => {
        const configName = block.getFieldValue('CONFIG_NAME') ?? '';
        const destPath =
            jsGenerator.valueToCode(block, 'DEST_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const configs = getWorkspaceServerContext(block.workspace)?.serverConfigs ?? _serverConfigs;
        const configUrl = configs.find((c) => c.name === configName)?.url ?? '';

        return `await downloadServerConfig(${JSON.stringify(configName)}, ${destPath}, ${JSON.stringify(configName)}, ${JSON.stringify(configUrl)});\n`;
    });

    register(BLOCK_TYPES.DOWNLOAD_LIBRARY_FILE, (block: any) => {
        const id = block.getFieldValue('LIBRARY_FILE_ID') ?? '__none__';
        const destination = jsGenerator.valueToCode(block, 'DEST_PATH', jsGenerator.ORDER_ATOMIC) || '""';
        return `await downloadLibraryFile(${JSON.stringify(id)}, ${destination});\n`;
    });

    register(BLOCK_TYPES.GET_CONFIG_VALUE, (block: any) => {
        const key = block.getFieldValue('CONFIG_KEY') ?? '';
        return [`getConfigValue(${JSON.stringify(key)})`, jsGenerator.ORDER_FUNCTION_CALL];
    });

    const hexToBytesExpression = (value: string) =>
        `((hex) => { if (typeof hex !== "string" || !/^(?:[a-f\\d]{2})*$/i.test(hex)) throw new Error("Invalid hexadecimal data"); return Uint8Array.from(hex.match(/../g) || [], (byte) => parseInt(byte, 16)); })(${value})`;

    register(BLOCK_TYPES.HEX_TO_BYTES, (block: any) => {
        const hex = jsGenerator.valueToCode(block, 'HEX', jsGenerator.ORDER_NONE) || '""';
        return [hexToBytesExpression(hex), jsGenerator.ORDER_FUNCTION_CALL];
    });

    register(BLOCK_TYPES.SIGN_BYTES, (block: any) => {
        const bytes = jsGenerator.valueToCode(block, 'BYTES', jsGenerator.ORDER_NONE) || '""';
        const key = jsGenerator.valueToCode(block, 'KEY_HEX', jsGenerator.ORDER_NONE) || '""';
        const algorithm = JSON.stringify(block.getFieldValue('ALGORITHM') ?? 'HMAC-SHA1');
        const normalizedBytes = `((value) => typeof value === "string" ? ${hexToBytesExpression('value')} : value)(${bytes})`;
        return [`(await signBytes(${normalizedBytes}, { algorithm: ${algorithm}, keyHex: ${key} }))`, jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.SHA1_PREFIX, (block: any) => {
        const prefix = jsGenerator.valueToCode(block, 'PREFIX', jsGenerator.ORDER_NONE) || '""';
        const bytes = jsGenerator.valueToCode(block, 'BYTES', jsGenerator.ORDER_NONE) || '""';
        return [`(await (async (prefix, data) => { const toBytes = (value) => typeof value === "string" ? ${hexToBytesExpression('value')} : value; prefix = toBytes(prefix); data = toBytes(data); if (!(prefix instanceof Uint8Array) || !(data instanceof Uint8Array)) throw new TypeError("SHA-1 inputs must be hex text or Uint8Array"); if (!globalThis.crypto?.subtle) throw new Error("SHA-1 requires Web Crypto in the script runtime"); const combined = new Uint8Array(prefix.length + data.length); combined.set(prefix); combined.set(data, prefix.length); const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", combined)); return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""); })(${prefix}, ${bytes}))`, jsGenerator.ORDER_ATOMIC];
    });

    const expressionInput = (block: any, name: string, fallback: string) =>
        jsGenerator.valueToCode(block, name, jsGenerator.ORDER_NONE) || fallback;

    register(BLOCK_TYPES.NUMBER_VALUE, (block: any) => [String(Number(block.getFieldValue('VALUE'))), jsGenerator.ORDER_ATOMIC]);
    register(BLOCK_TYPES.BIGINT_VALUE, (block: any) => {
        const value = String(block.getFieldValue('VALUE') ?? '0').replace(/n$/, '');
        return [`BigInt(${JSON.stringify(value)})`, jsGenerator.ORDER_FUNCTION_CALL];
    });
    register(BLOCK_TYPES.TO_BIGINT, (block: any) => [`BigInt(${expressionInput(block, 'VALUE', '"0"')})`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.BIGINT_AS_UINT_N, (block: any) => [`BigInt.asUintN(${expressionInput(block, 'BITS', '64')}, ${expressionInput(block, 'VALUE', '0n')})`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.BIGINT_OPERATION, (block: any) => {
        const operator = block.getFieldValue('OP');
        if (!['^', '&', '|', '*', '+', '-'].includes(operator)) throw new Error('Invalid BigInt operation');
        return [`(${expressionInput(block, 'LEFT', '0n')} ${operator} ${expressionInput(block, 'RIGHT', '0n')})`, jsGenerator.ORDER_ATOMIC];
    });
    register(BLOCK_TYPES.NUMBER_TO_STRING, (block: any) => [`(${expressionInput(block, 'VALUE', '0')}).toString(${expressionInput(block, 'RADIX', '10')})`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.TEXT_UPPERCASE, (block: any) => [`(${expressionInput(block, 'TEXT', '""')}).toUpperCase()`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.TEXT_LOWERCASE, (block: any) => [`(${expressionInput(block, 'TEXT', '""')}).toLowerCase()`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.TEXT_PAD_START, (block: any) => [`(${expressionInput(block, 'TEXT', '""')}).padStart(${expressionInput(block, 'LENGTH', '0')}, ${expressionInput(block, 'PAD', '" "')})`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.TEXT_PAD_END, (block: any) => [`(${expressionInput(block, 'TEXT', '""')}).padEnd(${expressionInput(block, 'LENGTH', '0')}, ${expressionInput(block, 'PAD', '" "')})`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.TEXT_LENGTH, (block: any) => [`(${expressionInput(block, 'TEXT', '""')}).length`, jsGenerator.ORDER_MEMBER]);
    register(BLOCK_TYPES.TEXT_CHAR_CODE, (block: any) => [`(${expressionInput(block, 'TEXT', '""')}).charCodeAt(${expressionInput(block, 'INDEX', '0')})`, jsGenerator.ORDER_FUNCTION_CALL]);
    register(BLOCK_TYPES.TEXT_IF_EQUAL, (block: any) => [`(${expressionInput(block, 'LEFT', '""')} === ${expressionInput(block, 'RIGHT', '""')} ? ${expressionInput(block, 'THEN', '""')} : ${expressionInput(block, 'ELSE', '""')})`, jsGenerator.ORDER_ATOMIC]);
    register(BLOCK_TYPES.TEXT_REPLACE_PATTERN, (block: any) => {
        const text = expressionInput(block, 'TEXT', '""');
        const pattern = expressionInput(block, 'PATTERN', '""');
        const replacement = expressionInput(block, 'REPLACEMENT', '""');
        return [`(${text}).replace(new RegExp(${pattern}, "gu"), () => ${replacement})`, jsGenerator.ORDER_FUNCTION_CALL];
    });
    register(BLOCK_TYPES.ASSERT_TEXT_LENGTH, (block: any) => {
        const text = expressionInput(block, 'TEXT', '""');
        const min = Number(block.getFieldValue('MIN'));
        const max = Number(block.getFieldValue('MAX'));
        return `((text) => { if (typeof text !== "string" || text.length < ${min} || text.length > ${max}) throw new Error("Text length must be between ${min} and ${max} UTF-16 code units"); })(${text});\n`;
    });
    register(BLOCK_TYPES.FOR_INDEX, (block: any) => {
        const name = block.getFieldValue('VAR_NAME') || 'INDEX';
        return `for (let ${name} = 0; ${name} < ${expressionInput(block, 'END', '0')}; ${name}++) {\n${jsGenerator.statementToCode(block, 'DO')}}\n`;
    });
    register(BLOCK_TYPES.ASSIGN_VARIABLE, (block: any) => `${block.getFieldValue('VAR_NAME') || 'MY_VAR'} = ${expressionInput(block, 'VALUE', '""')};\n`);

    register(BLOCK_TYPES.TEXT_HASH_48, (block: any) => {
        const text = jsGenerator.valueToCode(block, 'TEXT', jsGenerator.ORDER_NONE) || '""';
        return [`((text) => { let hash = 1469598103934665603n; for (let index = 0; index < text.length; index++) { hash ^= BigInt(text.charCodeAt(index)); hash = BigInt.asUintN(64, hash * 1099511628211n); } return (hash & 0xffffffffffffn).toString(16).toUpperCase().padStart(12, "0"); })(${text})`, jsGenerator.ORDER_FUNCTION_CALL];
    });

    register(BLOCK_TYPES.UTF16LE, (block: any) => {
        const text =
            jsGenerator.valueToCode(block, 'TEXT', jsGenerator.ORDER_ATOMIC) ||
            '""';
        return [`toUtf16LE(${text})`, jsGenerator.ORDER_FUNCTION_CALL];
    });

    register(BLOCK_TYPES.ANSI_ENCODE, (block: any) => {
        const text =
            jsGenerator.valueToCode(block, 'TEXT', jsGenerator.ORDER_ATOMIC) ||
            '""';
        return [`toANSI(${text})`, jsGenerator.ORDER_FUNCTION_CALL];
    });

    register(BLOCK_TYPES.PACKAGE_FILE, () => {
        return ['packageFile', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.PACKAGE_LOCATION, () => {
        return ['packageLocation', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.EXTRACT_ARCHIVE, (block: any) => {
        const srcPath =
            jsGenerator.valueToCode(block, 'SRC_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const srcName =
            jsGenerator.valueToCode(block, 'SRC_NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const destPath =
            jsGenerator.valueToCode(block, 'DEST_PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';

        return `await extractArchive(${srcPath}, ${srcName}, ${destPath});
`;
    });

    register(BLOCK_TYPES.RUN_INSTALLER, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';

        const argItems: string[] = [];
        let argBlock = block.getInputTargetBlock('args');
        while (argBlock) {
            if (argBlock.type === BLOCK_TYPES.INSTALLER_ARG) {
                const key = argBlock.getFieldValue('KEY') ?? '';
                const escapedKey = key.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                const valueCode =
                    jsGenerator.valueToCode(argBlock, 'VALUE_INPUT', jsGenerator.ORDER_NONE) ||
                    '""';
                argItems.push(`{"${escapedKey}": ${valueCode}}`);
            } else if (argBlock.type === BLOCK_TYPES.INSTALLER_ARG_STRING) {
                const valueCode =
                    jsGenerator.valueToCode(argBlock, 'VALUE_INPUT', jsGenerator.ORDER_NONE) ||
                    '""';
                argItems.push(valueCode);
            }
            argBlock = argBlock.getNextBlock?.() ?? null;
        }

        const argsArray = `[${argItems.join(', ')}]`;
        return `await runInstaller(${path}, ${name}, ${argsArray});
`;
    });

    register(BLOCK_TYPES.INSTALLER_ARG, () => {
        return '';
    });

    register(BLOCK_TYPES.INSTALLER_ARG_STRING, () => {
        return '';
    });

    register(BLOCK_TYPES.CUSTOM_VARIABLE, (block: any) => {
        const name = block.getFieldValue('VAR_NAME') ?? '';
        if (block.workspace) {
            const framedDefines = getFramedDefineBlocks(block.workspace);
            for (const b of framedDefines) {
                if (b.getFieldValue('VAR_NAME')?.trim() === name) {
                    const valueCode =
                        jsGenerator.valueToCode(b, 'VALUE', jsGenerator.ORDER_ATOMIC) || '""';
                    return [valueCode, jsGenerator.ORDER_ATOMIC];
                }
            }
        }
        return ['""', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.DEFINE_CUSTOM_VAR, () => {
        return ''; // Definition blocks emit no code — they are resolved by reference blocks
    });

    register(BLOCK_TYPES.CUSTOM_VAR_FRAME, () => {
        return ''; // Frame block emits no code — it is purely organisational
    });

    register(BLOCK_TYPES.SET_VARIABLE, (block: any) => {
        const name = (block.getFieldValue('VAR_NAME') ?? 'MY_VAR').trim() || 'MY_VAR';
        const value = jsGenerator.valueToCode(block, 'VALUE', jsGenerator.ORDER_ATOMIC) || '""';
        return `let ${name} = ${value};\n`;
    });

    register(BLOCK_TYPES.GET_VARIABLE, (block: any) => {
        const name = (block.getFieldValue('VAR_NAME') ?? '').trim();
        if (!name || name === '__none__') return ['""', jsGenerator.ORDER_ATOMIC];
        return [name, jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.GET_OR_START_SERVER, (block: any) => {
        const thenCode = jsGenerator.statementToCode(block, 'DO');
        const fallbackCode = jsGenerator.statementToCode(block, 'FALLBACK');
        const hasFallback = fallbackCode.trim().length > 0;

        // Important: only wrap the server acquisition in try/catch.
        // Errors in the "then" section should propagate normally.
        return (
            `let __lnxServer = null;\n`
            + `let __lnxServerError = null;\n`
            + `try {\n`
            + `  if (typeof getOrStartServer !== "function") {\n`
            + `    throw new Error("Get or Start Server runtime is missing getOrStartServer().");\n`
            + `  }\n`
            + `  __lnxServer = await getOrStartServer();\n`
            + `} catch (error) {\n`
            + `  __lnxServerError = error;\n`
            + `}\n`
            + `const __lnxHasServer = Boolean(__lnxServer && typeof __lnxServer === "object" && (__lnxServer.ipAddress || __lnxServer.ip || __lnxServer.host) && (__lnxServer.serverPort || __lnxServer.port));\n`
            + `if (__lnxHasServer) {\n`
            + `${thenCode}`
            + `} else {\n`
            + (hasFallback
                ? `${fallbackCode}`
                : `  throw (__lnxServerError ?? new Error("No server available (no agents online or server not ready)."));\n`)
            + `}\n`
        );
    });

    register(BLOCK_TYPES.GAME_SERVER_IP, () => {
        return ['gameServerIp', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.GAME_SERVER_PORT, () => {
        return ['gameServerPort', jsGenerator.ORDER_ATOMIC];
    });

    register(BLOCK_TYPES.GAME_SERVER_ADDRESS, () => {
        return ['gameServerIp + ":" + gameServerPort', jsGenerator.ORDER_ATOMIC];
    });

};
