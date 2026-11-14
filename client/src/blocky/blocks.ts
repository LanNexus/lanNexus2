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
    EDIT_REGISTRY: 'edit_registry',
    DELETE_REGISTRY: 'delete_registry',
    TEXT_LITERAL: 'text_literal',
    TEXT_COMPOSE: 'text_compose',
    TEXT_COMPOSE_CONTAINER: 'text_compose_container',
    TEXT_COMPOSE_ITEM: 'text_compose_item',
    LINE: 'line_literal',
    CREATE_HEX_FILE: 'create_hex_file',
    HEX_SECTION: 'hex_section',
    UTF16LE: 'utf16le_encode',
    ANSI_ENCODE: 'ansi_encode',
    FIND_REPLACE_IN_FILE: 'find_replace_in_file',
    APPEND_FILE: 'append_file',
    DOWNLOAD_SERVER_CONFIG: 'download_server_config',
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
                    .setCheck('String');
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
                        const setBlocks = block.workspace.getBlocksByType(BLOCK_TYPES.SET_VARIABLE, false);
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
                this.setOutput(true, 'String');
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
        const rawParamParts: string[] = [];
        let hasEqualsPair = false;
        let pairBlock = block.getInputTargetBlock('launchParams');

        while (pairBlock) {
            if (pairBlock.type === BLOCK_TYPES.KEY_VALUE_PAIR) {
                const key = pairBlock.getFieldValue('KEY') ?? '';
                const escapedKey = key.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                const valueCode =
                    jsGenerator.valueToCode(
                        pairBlock,
                        'VALUE_INPUT',
                        jsGenerator.ORDER_NONE,
                    ) || toTemplateLiteral('');
                params.push(`"${escapedKey}": ${valueCode}`);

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

                if (rawParamParts.length) rawParamParts.push(toTemplateLiteral(' '));
                rawParamParts.push(
                    mergeAsTemplateLiteral([
                        toTemplateLiteral(key),
                        toTemplateLiteral('='),
                        valueCode,
                    ]),
                );
            }

            pairBlock = pairBlock.getNextBlock?.() ?? null;
        }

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

    register(BLOCK_TYPES.CREATE_HEX_FILE, (block: any) => {
        const path =
            jsGenerator.valueToCode(block, 'PATH', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const name =
            jsGenerator.valueToCode(block, 'NAME', jsGenerator.ORDER_ATOMIC) ||
            '""';
        const bufferSize = Number(block.getFieldValue('BUFFER_SIZE') ?? 65536);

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

    register(BLOCK_TYPES.GET_CONFIG_VALUE, (block: any) => {
        const key = block.getFieldValue('CONFIG_KEY') ?? '';
        return [`getConfigValue(${JSON.stringify(key)})`, jsGenerator.ORDER_FUNCTION_CALL];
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
