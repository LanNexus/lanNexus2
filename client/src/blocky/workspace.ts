import * as Blockly from 'blockly';
import { javascriptGenerator } from 'blockly/javascript';
import { BLOCK_TYPES, registerBlocks, registerGenerators } from './blocks.js';
import { createToolboxConfig, toolboxConfig } from './toolboxes.js';
import { getServerToolboxContext, setWorkspaceServerContext } from './server-context';
import { validateWorkspaceOperation, type ScriptOperation } from './operation-context';

declare global {
    interface Window {
        Blockly?: typeof Blockly;
    }
}

type Runtime = {
    run: (
        gameEXE: string,
        launchParams?: string | Record<string, string>,
    ) => Promise<unknown> | unknown;
    runCommand?: (
        command: string,
        cwd: string,
        options?: {
            newWindow?: boolean;
            detached?: boolean;
        },
    ) => Promise<unknown> | unknown;
    createFolder: (path: string, name: string) => Promise<unknown> | unknown;
    createFile: (
        path: string,
        name: string,
        lines: string[],
    ) => Promise<unknown> | unknown;
    removeFolder: (path: string, name: string) => Promise<unknown> | unknown;
    removeFile: (path: string, name: string) => Promise<unknown> | unknown;
    copyFile: (srcPath: string, srcName: string, destPath: string, destName: string) => Promise<unknown> | unknown;
    copyFolder: (srcPath: string, srcName: string, destPath: string, destName: string) => Promise<unknown> | unknown;
    moveFile: (srcPath: string, srcName: string, destPath: string, destName: string) => Promise<unknown> | unknown;
    moveFolder: (srcPath: string, srcName: string, destPath: string, destName: string) => Promise<unknown> | unknown;
    editRegistry: (
        hkey: string,
        path: string,
        name: string,
        type: string,
        data: string,
    ) => Promise<unknown> | unknown;
    createHexFile: (
        path: string,
        name: string,
        bufferSize: number,
        sections: Array<{ address: string; data: string }>,
    ) => Promise<unknown> | unknown;
    toUtf16LE: (text: string) => string;
    toANSI: (text: string) => string;
    findReplaceInFile: (path: string, name: string, find: string, replace: string) => Promise<unknown> | unknown;
    getOrStartServer: () => Promise<unknown> | unknown;
};

type CreateWorkspaceOptions = {
    toolboxDefinition?: Blockly.utils.toolbox.ToolboxDefinition;
    themeFactory?: (blockly: typeof Blockly) => Blockly.Theme;
    runtime?: Runtime;
    workspaceContainerId?: string;
    workspaceContainer?: HTMLElement | null;
    readOnly?: boolean;
};

type MissingInputError = {
    blockId: string;
    blockType: string;
    inputName: string;
    message: string;
};

// Shared clipboard for all Blockly workspaces
let sharedClipboard: object | null = null;

let activeWorkspace: Blockly.WorkspaceSvg | null = null;
let hasRegistered = false;
const centeredWorkspaces = new WeakSet<Blockly.WorkspaceSvg>();
const workspaceObservers = new WeakMap<Blockly.WorkspaceSvg, ResizeObserver>();
const trackedWorkspaces = new Set<Blockly.WorkspaceSvg>();
let hasGlobalListeners = false;
let hasBlocklyInputProtection = false;
let blocklyInputProtectionObserver: MutationObserver | null = null;
const workspaceRuntime = new WeakMap<Blockly.WorkspaceSvg, Runtime>();

const applyBlocklyInputProtection = (
    field: HTMLInputElement | HTMLTextAreaElement,
) => {
    field.setAttribute('autocomplete', 'off');
    field.setAttribute('autocorrect', 'off');
    field.setAttribute('autocapitalize', 'off');
    field.setAttribute('spellcheck', 'false');
    field.setAttribute('data-lpignore', 'true');
    field.setAttribute('data-1p-ignore', 'true');
    field.setAttribute('data-bwignore', 'true');

    if (!field.getAttribute('name')) {
        field.setAttribute('name', 'blockly-field-input');
    }
};

const protectBlocklyWidgetInputs = () => {
    const widget = document.querySelector('.blocklyWidgetDiv');
    if (!(widget instanceof HTMLElement)) {
        return;
    }

    widget.setAttribute('autocomplete', 'off');
    widget.setAttribute('data-lpignore', 'true');
    widget.setAttribute('data-1p-ignore', 'true');
    widget.setAttribute('data-bwignore', 'true');

    const fields = widget.querySelectorAll('input, textarea');
    fields.forEach((field) => {
        if (
            field instanceof HTMLInputElement ||
            field instanceof HTMLTextAreaElement
        ) {
            applyBlocklyInputProtection(field);
        }
    });
};

const registerBlocklyInputProtection = () => {
    if (hasBlocklyInputProtection) {
        return;
    }

    document.addEventListener(
        'focusin',
        (event) => {
            const target = event.target;

            if (
                !(target instanceof HTMLInputElement) &&
                !(target instanceof HTMLTextAreaElement)
            ) {
                return;
            }

            if (!target.closest('.blocklyWidgetDiv')) {
                return;
            }

            applyBlocklyInputProtection(target);
        },
        true,
    );

    if (!blocklyInputProtectionObserver) {
        blocklyInputProtectionObserver = new MutationObserver(() => {
            protectBlocklyWidgetInputs();
        });
        blocklyInputProtectionObserver.observe(document.body, {
            childList: true,
            subtree: true,
        });
    }

    protectBlocklyWidgetInputs();
    hasBlocklyInputProtection = true;
};

const getBlockly = () => {
    if (typeof window !== 'undefined' && !window.Blockly) {
        window.Blockly = Blockly;
    }

    return Blockly;
};

const ensureRegistered = (blockly: typeof Blockly) => {
    if (hasRegistered) {
        return;
    }

    registerBlocks(blockly);
    registerGenerators(blockly);
    hasRegistered = true;
};

const getJavaScriptGenerator = (blockly: typeof Blockly) => {
    const blocklyWithGenerator = blockly as typeof Blockly & {
        JavaScript?: typeof javascriptGenerator;
    };

    return blocklyWithGenerator.JavaScript ?? javascriptGenerator;
};

const getEventBlockId = (event: Blockly.Events.Abstract): string | null => {
    if ('blockId' in event && typeof event.blockId === 'string') {
        return event.blockId;
    }

    return null;
};

const enforceSingleStart = (
    workspace: Blockly.WorkspaceSvg,
    event: Blockly.Events.Abstract,
) => {
    const startBlocks = workspace.getBlocksByType(BLOCK_TYPES.START, false);

    if (startBlocks.length <= 1) {
        return;
    }

    const blockId = getEventBlockId(event);
    const newBlock = blockId ? workspace.getBlockById(blockId) : null;

    if (newBlock && newBlock.type === BLOCK_TYPES.START) {
        newBlock.dispose(true);
        console.warn('Only one Start block is allowed.');
        return;
    }

    startBlocks.slice(1).forEach((block) => block.dispose(true));
    console.warn('Only one Start block is allowed.');
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const copyBlocksToSharedClipboard = (_workspace: Blockly.WorkspaceSvg) => {
    const selected = Blockly.getSelected();

    if (!selected || !(selected instanceof Blockly.BlockSvg)) {
        return false;
    }

    try {
        const blockJson = Blockly.serialization.blocks.save(selected, {
            addCoordinates: true,
            addInputBlocks: true,
            addNextBlocks: true,
        });
        sharedClipboard = blockJson;
        return true;
    } catch (error) {
        console.error('Error copying block:', error);
        return false;
    }
};

const pasteBlocksFromSharedClipboard = (workspace: Blockly.WorkspaceSvg) => {
    if (!sharedClipboard) {
        return false;
    }

    try {
        const blockJson = structuredClone(sharedClipboard) as Blockly.serialization.blocks.State;

        // Offset pasted blocks slightly so they don't overlap
        if (typeof blockJson.x === 'number') {
            blockJson.x += 20;
        }
        if (typeof blockJson.y === 'number') {
            blockJson.y += 20;
        }

        const newBlock = Blockly.serialization.blocks.append(
            blockJson,
            workspace,
            { recordUndo: true },
        );

        if (newBlock) {
            // Select the newly pasted block
            if (newBlock instanceof Blockly.BlockSvg) {
                Blockly.common.setSelected(newBlock);
            }

            // Update clipboard position for subsequent pastes
            sharedClipboard = blockJson;
        }

        return true;
    } catch (error) {
        console.error('Error pasting block:', error);
        return false;
    }
};

const cutBlocksToSharedClipboard = (workspace: Blockly.WorkspaceSvg) => {
    const selected = Blockly.getSelected();

    if (!selected || !(selected instanceof Blockly.BlockSvg)) {
        return false;
    }

    if (copyBlocksToSharedClipboard(workspace)) {
        selected.dispose(true, true);
        return true;
    }

    return false;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const setupSharedClipboard = (_workspace: Blockly.WorkspaceSvg) => {
    const shortcutRegistry = Blockly.ShortcutRegistry.registry;

    // Register custom copy action
    const copyShortcut: Blockly.ShortcutRegistry.KeyboardShortcut = {
        name: 'shared_copy',
        preconditionFn: (workspace) => {
            return !workspace.options.readOnly && !!Blockly.getSelected();
        },
        callback: (workspace) => {
            return copyBlocksToSharedClipboard(
                workspace as Blockly.WorkspaceSvg,
            );
        },
        keyCodes: [],
    };

    // Register custom paste action
    const pasteShortcut: Blockly.ShortcutRegistry.KeyboardShortcut = {
        name: 'shared_paste',
        preconditionFn: (workspace) => {
            return !workspace.options.readOnly && !!sharedClipboard;
        },
        callback: (workspace) => {
            return pasteBlocksFromSharedClipboard(
                workspace as Blockly.WorkspaceSvg,
            );
        },
        keyCodes: [],
    };

    // Register custom cut action
    const cutShortcut: Blockly.ShortcutRegistry.KeyboardShortcut = {
        name: 'shared_cut',
        preconditionFn: (workspace) => {
            const selected = Blockly.getSelected();
            return (
                !workspace.options.readOnly &&
                !!selected &&
                selected instanceof Blockly.BlockSvg &&
                selected.isDeletable()
            );
        },
        callback: (workspace) => {
            return cutBlocksToSharedClipboard(
                workspace as Blockly.WorkspaceSvg,
            );
        },
        keyCodes: [],
    };

    const shortcuts = shortcutRegistry.getRegistry();
    for (const name of ['copy', 'paste', 'cut', 'shared_copy', 'shared_paste', 'shared_cut']) {
        if (shortcuts[name]) shortcutRegistry.unregister(name);
    }

    shortcutRegistry.register(copyShortcut);
    shortcutRegistry.register(pasteShortcut);
    shortcutRegistry.register(cutShortcut);

    // Add key mappings with Ctrl modifier
    const ctrlC = shortcutRegistry.createSerializedKey(
        Blockly.utils.KeyCodes.C,
        [Blockly.utils.KeyCodes.CTRL],
    );
    const ctrlV = shortcutRegistry.createSerializedKey(
        Blockly.utils.KeyCodes.V,
        [Blockly.utils.KeyCodes.CTRL],
    );
    const ctrlX = shortcutRegistry.createSerializedKey(
        Blockly.utils.KeyCodes.X,
        [Blockly.utils.KeyCodes.CTRL],
    );

    // Also support Cmd on Mac
    const metaC = shortcutRegistry.createSerializedKey(
        Blockly.utils.KeyCodes.C,
        [Blockly.utils.KeyCodes.META],
    );
    const metaV = shortcutRegistry.createSerializedKey(
        Blockly.utils.KeyCodes.V,
        [Blockly.utils.KeyCodes.META],
    );
    const metaX = shortcutRegistry.createSerializedKey(
        Blockly.utils.KeyCodes.X,
        [Blockly.utils.KeyCodes.META],
    );

    shortcutRegistry.addKeyMapping(ctrlC, 'shared_copy', true);
    shortcutRegistry.addKeyMapping(ctrlV, 'shared_paste', true);
    shortcutRegistry.addKeyMapping(ctrlX, 'shared_cut', true);
    shortcutRegistry.addKeyMapping(metaC, 'shared_copy', true);
    shortcutRegistry.addKeyMapping(metaV, 'shared_paste', true);
    shortcutRegistry.addKeyMapping(metaX, 'shared_cut', true);
};

let hasSharedClipboardSetup = false;

const ensureDefaultChain = (workspace: Blockly.Workspace) => {
    const startBlocks = workspace.getBlocksByType(BLOCK_TYPES.START, false);

    if (startBlocks.length > 0) {
        return;
    }

    const start = workspace.newBlock(BLOCK_TYPES.START);
    if (start instanceof Blockly.BlockSvg) {
        start.initSvg();
        start.render();
    }
    start.moveBy(40, 40);
};

export const centerWorkspace = (workspace: Blockly.WorkspaceSvg) => {
    const metrics = workspace.getMetrics();
    if (!metrics || workspace.getTopBlocks(false).length === 0) {
        return;
    }

    const bounds = workspace.getBlocksBoundingBox();
    const scale = workspace.getScale();
    const x = (metrics.viewWidth - (bounds.right - bounds.left) * scale) / 2 - bounds.left * scale;
    const y = 24 - bounds.top * scale;
    workspace.scroll(x, y);
};

const resizeWorkspaceInternal = (workspace: Blockly.WorkspaceSvg) => {
    const Blockly = getBlockly();

    if (!Blockly) {
        return;
    }

    if (typeof workspace.resize === 'function') {
        workspace.resize();
    }

    if (typeof Blockly.svgResize === 'function') {
        Blockly.svgResize(workspace);
    }
};

const scheduleAutoCenter = (workspace: Blockly.WorkspaceSvg) => {
    if (centeredWorkspaces.has(workspace)) {
        return;
    }

    centeredWorkspaces.add(workspace);

    scheduleCenter(workspace);
};

export const scheduleCenter = (workspace: Blockly.WorkspaceSvg) => {
    requestAnimationFrame(() => {
        if (!trackedWorkspaces.has(workspace)) return;
        resizeWorkspaceInternal(workspace);
        centerWorkspace(workspace);

        requestAnimationFrame(() => {
            if (!trackedWorkspaces.has(workspace)) return;
            resizeWorkspaceInternal(workspace);
            centerWorkspace(workspace);
        });
    });
};

const setupResizeObserver = (
    workspace: Blockly.WorkspaceSvg,
    container: HTMLElement,
) => {
    if (!('ResizeObserver' in window)) {
        return;
    }

    const existingObserver = workspaceObservers.get(workspace);

    if (existingObserver) {
        existingObserver.disconnect();
    }

    const observer = new ResizeObserver(() => {
        resizeWorkspaceInternal(workspace);
    });

    observer.observe(container);
    workspaceObservers.set(workspace, observer);
};

const registerGlobalListeners = () => {
    if (hasGlobalListeners) {
        return;
    }

    const handleResize = () => {
        trackedWorkspaces.forEach((workspace) => {
            resizeWorkspaceInternal(workspace);
        });
    };

    window.addEventListener('resize', handleResize);
    document.addEventListener('fullscreenchange', handleResize);
    hasGlobalListeners = true;
};

const getStartBlock = (workspace: Blockly.Workspace) => {
    const startBlocks = workspace.getBlocksByType(BLOCK_TYPES.START, false);
    return startBlocks[0] ?? null;
};

/**
 * Walk all blocks reachable from the Start block (following next-connections
 * and every input connection) and return their IDs.
 */
const getReachableBlockIds = (
    workspace: Blockly.Workspace,
): Set<string> => {
    const start = getStartBlock(workspace);

    if (!start) {
        return new Set();
    }

    const reachable = new Set<string>();
    const queue: Blockly.Block[] = [start];

    while (queue.length > 0) {
        const block = queue.shift()!;

        if (reachable.has(block.id)) {
            continue;
        }

        reachable.add(block.id);

        const nextBlock = block.nextConnection?.targetBlock();

        if (nextBlock) {
            queue.push(nextBlock);
        }

        for (const input of block.inputList) {
            const child = input.connection?.targetBlock();

            if (child) {
                queue.push(child);
            }
        }
    }

    return reachable;
};

/**
 * Enable/disable blocks based on whether they are connected to the Start
 * block chain. Disabled blocks render with Blockly's built-in hatch pattern
 * so users can see they will not be included in code generation.
 */
export const updateDisconnectedBlockStyles = (
    workspace: Blockly.Workspace,
) => {
    const Blockly = getBlockly();

    if (!Blockly) {
        return;
    }

    const reachable = getReachableBlockIds(workspace);

    Blockly.Events.disable();

    try {
        workspace.getAllBlocks(false).forEach((block) => {
            if (block.isInFlyout) {
                return;
            }

            const shouldBeEnabled = reachable.has(block.id);

            if (block.isEnabled() !== shouldBeEnabled) {
                block.setDisabledReason(!shouldBeEnabled, 'disconnected');
            }
        });
    } finally {
        Blockly.Events.enable();
    }
};

export const createWorkspace = ({
    toolboxDefinition,
    themeFactory,
    runtime,
    workspaceContainerId,
    workspaceContainer,
    readOnly = false,
}: CreateWorkspaceOptions): Blockly.WorkspaceSvg => {
    const Blockly = getBlockly();

    if (!Blockly) {
        throw new Error('Blockly is not available on window.Blockly.');
    }

    const container =
        workspaceContainer ??
        (workspaceContainerId
            ? document.getElementById(workspaceContainerId)
            : null);

    if (!container) {
        throw new Error('Workspace container not found.');
    }

    ensureRegistered(Blockly);
    if (!readOnly) registerBlocklyInputProtection();

    const resolvedRuntime = runtime ?? null;

    const workspace = Blockly.inject(container, {
        readOnly,
        toolbox: readOnly ? undefined : toolboxDefinition ?? toolboxConfig,
        theme: themeFactory ? themeFactory(Blockly) : Blockly.Themes.Classic,
        renderer: 'zelos',
        grid: {
            spacing: 20,
            length: 3,
            colour: '#d1d5db',
            snap: !readOnly,
        },
        zoom: {
            controls: true,
            wheel: !readOnly,
            startScale: 0.8,
            maxScale: 2,
            minScale: 0.5,
            scaleSpeed: 1.1,
        },
        trashcan: !readOnly,
        scrollbars: true,
        move: readOnly ? { drag: true, scrollbars: true, wheel: false } : undefined,
    });

    trackedWorkspaces.add(workspace);
    registerGlobalListeners();
    setupResizeObserver(workspace, container);
    if (readOnly) return workspace;

    activeWorkspace = workspace;
    const serverContext = toolboxDefinition && typeof toolboxDefinition === 'object'
        ? getServerToolboxContext(toolboxDefinition) : undefined;
    if (serverContext) setWorkspaceServerContext(workspace, serverContext);

    // Setup shared clipboard on first workspace creation
    if (!hasSharedClipboardSetup) {
        setupSharedClipboard(workspace);
        hasSharedClipboardSetup = true;
    }

    workspace.addChangeListener((event) => {
        if (event.type === Blockly.Events.BLOCK_CREATE) {
            enforceSingleStart(workspace, event);
        }

        if (
            event.type === Blockly.Events.BLOCK_CREATE ||
            event.type === Blockly.Events.BLOCK_MOVE ||
            event.type === Blockly.Events.BLOCK_DELETE ||
            event.type === Blockly.Events.FINISHED_LOADING
        ) {
            updateDisconnectedBlockStyles(workspace);
        }

        if (event.type === Blockly.Events.FINISHED_LOADING) {
            scheduleAutoCenter(workspace);
        }
    });

    ensureDefaultChain(workspace);

    scheduleAutoCenter(workspace);

    if (resolvedRuntime) {
        workspaceRuntime.set(workspace, resolvedRuntime);
    }

    return workspace;
};

export const destroyWorkspace = (
    workspace: Blockly.WorkspaceSvg | null = activeWorkspace,
) => {
    if (!workspace) {
        return;
    }

    trackedWorkspaces.delete(workspace);

    const observer = workspaceObservers.get(workspace);

    if (observer) {
        observer.disconnect();
        workspaceObservers.delete(workspace);
    }

    if (activeWorkspace === workspace) {
        activeWorkspace = null;
    }
};

export const validateBlocks = (
    workspace: Blockly.WorkspaceSvg | null = activeWorkspace,
) => {
    if (!workspace) {
        return [];
    }

    const Blockly = getBlockly();

    if (!Blockly) {
        return [];
    }

    const errors: MissingInputError[] = [];
    const blocks = workspace.getAllBlocks(false);

    blocks.forEach((block) => {
        block.inputList.forEach((input) => {
            if (input.type !== Blockly.inputs.inputTypes.VALUE) {
                return;
            }

            const targetBlock = input.connection?.targetBlock();

            if (!targetBlock) {
                errors.push({
                    blockId: block.id,
                    blockType: block.type,
                    inputName: input.name,
                    message: `${block.type} is missing value for ${input.name}.`,
                });
            }
        });
    });

    return errors;
};

export const generateCode = (
    workspace: Blockly.Workspace | null = activeWorkspace,
) => {
    if (!workspace) {
        return '';
    }

    const Blockly = getBlockly();

    if (!Blockly) {
        return '';
    }

    const jsGenerator = getJavaScriptGenerator(Blockly);

    if (!jsGenerator) {
        return '';
    }

    const start = getStartBlock(workspace);

    if (!start) {
        return '';
    }

    updateDisconnectedBlockStyles(workspace);
    jsGenerator.init(workspace);
    const code = jsGenerator.blockToCode(start);
    return typeof code === 'string' ? code : code[0];
};

export const generateJSON = (
    workspace: Blockly.WorkspaceSvg | null = activeWorkspace,
) => {
    if (!workspace) {
        return null;
    }

    const Blockly = getBlockly();

    if (!Blockly) {
        return null;
    }

    try {
        const json = Blockly.serialization.workspaces.save(workspace);
        return JSON.stringify(json);
    } catch (error) {
        console.error('Error generating Blockly JSON:', error);
        return null;
    }
};

export const loadFromJSON = (
    workspace: Blockly.Workspace | null = activeWorkspace,
    jsonString: string | null,
    throwOnError = false,
) => {
    if (!workspace || !jsonString) {
        return false;
    }

    const Blockly = getBlockly();

    if (!Blockly) {
        return false;
    }

    try {
        workspace.clear();
        const json = JSON.parse(jsonString, (_key, value) => {
            if (value?.type === 'launch_argument' && value.inputs?.VALUE_INPUT && !value.inputs.VALUE) {
                value.inputs.VALUE = value.inputs.VALUE_INPUT;
                delete value.inputs.VALUE_INPUT;
            }
            return value;
        });
        Blockly.serialization.workspaces.load(json, workspace);
        // After all blocks are loaded, restore any dropdown field values that were
        // deferred because their options weren't available during deserialization
        // (e.g. custom_variable blocks whose frame hadn't been loaded yet).
        workspace.getAllBlocks(false).forEach((block: Blockly.Block & { _pendingVarName?: string | null }) => {
            if (block._pendingVarName) {
                const name = block._pendingVarName;
                block._pendingVarName = null;
                block.setFieldValue(name, 'VAR_NAME');
            }
        });
        updateDisconnectedBlockStyles(workspace);
        if (workspace instanceof Blockly.WorkspaceSvg) {
            if (workspace.options.readOnly) scheduleCenter(workspace);
            else scheduleAutoCenter(workspace);
        }
        return true;
    } catch (error) {
        if (throwOnError) throw error;
        console.error('Error loading Blockly JSON:', error);
        workspace.clear();
        if (!workspace.options.readOnly) ensureDefaultChain(workspace);
        return false;
    }
};

export function generateHeadlessCode(
    state: Record<string, unknown>,
    context: import('./server-context').ServerWorkspaceContext = {},
    operation?: ScriptOperation,
): string {
    validateWorkspaceOperation(state, operation);
    ensureRegistered(Blockly);
    const workspace = new Blockly.Workspace();
    Blockly.Events.disable();
    try {
        setWorkspaceServerContext(workspace, context);
        if (!loadFromJSON(workspace, JSON.stringify(state), true)) throw new Error('Invalid Blockly workspace');
        return generateCode(workspace);
    } finally {
        workspace.dispose();
        Blockly.Events.enable();
    }
}

export function getHeadlessBlockCatalog(editorType: 'game' | 'server', operation?: ScriptOperation, context: import('./server-context').ServerWorkspaceContext = {}) {
    ensureRegistered(Blockly);
    const workspace = new Blockly.Workspace();
    Blockly.Events.disable();
    try {
        setWorkspaceServerContext(workspace, context);
        const toolbox = createToolboxConfig({ editorType, operation, ...context }) as Blockly.utils.toolbox.ToolboxInfo;
        const categories = [
            { kind: 'category' as const, name: 'Workspace', contents: [
                { kind: 'block' as const, type: 'start_block' },
                { kind: 'block' as const, type: 'text_literal' },
            ] },
            ...toolbox.contents,
        ];
        return categories.flatMap((item) => {
            if (!('contents' in item) || !Array.isArray(item.contents) || !('name' in item)) return [];
            return item.contents.flatMap((entry) => {
                if (!('type' in entry) || typeof entry.type !== 'string') return [];
                const block = workspace.newBlock(entry.type);
                const definition = {
                    category: item.name,
                    type: entry.type,
                    hasOutput: Boolean(block.outputConnection),
                    hasPrevious: Boolean(block.previousConnection),
                    hasNext: Boolean(block.nextConnection),
                    output: block.outputConnection?.getCheck() ?? null,
                    previous: block.previousConnection?.getCheck() ?? null,
                    next: block.nextConnection?.getCheck() ?? null,
                    inputs: block.inputList.map((input) => ({
                        name: input.name,
                        kind: input.type === Blockly.inputs.inputTypes.VALUE ? 'value'
                            : input.type === Blockly.inputs.inputTypes.STATEMENT ? 'statement' : 'dummy',
                        accepts: input.connection?.getCheck() ?? null,
                        fields: input.fieldRow.filter((field) => field.name).map((field) => ({
                            name: field.name,
                            value: field.getValue(),
                            options: field instanceof Blockly.FieldDropdown ? field.getOptions(false) : undefined,
                        })),
                    })),
                    defaultState: Blockly.serialization.blocks.save(block),
                };
                block.dispose();
                return [definition];
            });
        });
    } finally {
        workspace.dispose();
        Blockly.Events.enable();
    }
}

export const resizeWorkspace = (
    workspace: Blockly.WorkspaceSvg | null = activeWorkspace,
) => {
    if (!workspace) {
        return;
    }

    resizeWorkspaceInternal(workspace);
};

const BlocklyEditor = {
    createWorkspace,
    destroyWorkspace,
    generateCode,
    generateJSON,
    loadFromJSON,
    validateBlocks,
    resizeWorkspace,
};

export default BlocklyEditor;
