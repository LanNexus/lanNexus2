import * as Blockly from 'blockly';
import type { ServerConfig } from './types';

export interface ServerLibraryFile {
    id: number;
    name: string;
    originalFilename: string;
}

export interface ServerWorkspaceContext {
    launchVariables?: string[];
    serverConfigs?: ServerConfig[];
    serverConfigFields?: { key: string }[];
    serverLibraryFiles?: ServerLibraryFile[];
}

const contexts = new WeakMap<Blockly.Workspace, ServerWorkspaceContext>();
const toolboxContexts = new WeakMap<object, ServerWorkspaceContext>();

export function bindServerToolboxContext(toolbox: object, context: ServerWorkspaceContext): void {
    toolboxContexts.set(toolbox, context);
}

export function getServerToolboxContext(toolbox: object): ServerWorkspaceContext | undefined {
    return toolboxContexts.get(toolbox);
}

function serverContextOwner(workspace: Blockly.Workspace): Blockly.Workspace {
    const visited = new Set<Blockly.Workspace>();
    let owner = workspace;
    while (!visited.has(owner)) {
        visited.add(owner);
        // Blockly flyouts may have no parent/root, only a target workspace.
        const target = (owner as Blockly.Workspace & { targetWorkspace?: Blockly.Workspace | null }).targetWorkspace;
        const next = target ?? owner.getRootWorkspace();
        if (!next || next === owner) return owner;
        if (visited.has(next)) return workspace;
        owner = next;
    }
    return workspace;
}

export function getWorkspaceServerContext(workspace: Blockly.Workspace): ServerWorkspaceContext | undefined {
    return contexts.get(serverContextOwner(workspace));
}

export function workspaceVariableOptions(block: Blockly.Block): [string, string][] {
    const owner = serverContextOwner(block.workspace);
    const names = new Set(getWorkspaceServerContext(owner)?.launchVariables ?? []);
    for (const variable of owner.getAllBlocks(false)) {
        if (variable.type !== 'set_variable' && variable.type !== 'for_index') continue;
        const name = variable.getFieldValue('VAR_NAME')?.trim();
        if (name) names.add(name);
    }
    const options: [string, string][] = [...names].map(name => [name, name]);
    const selected = block.getFieldValue('VAR_NAME') as string | null;
    if (selected && selected !== '__none__' && !names.has(selected)) options.push([`${selected} (unavailable)`, selected]);
    if (!options.length || selected === '__none__') options.push(['(no variable selected)', '__none__']);
    return options;
}

export function serverContextOptions(block: Blockly.Block, fieldName: string): [string, string][] {
    const context = getWorkspaceServerContext(block.workspace);
    const names = fieldName === 'CONFIG_NAME'
        ? (context?.serverConfigs ?? []).map(({ name }) => name).filter(Boolean)
        : (context?.serverConfigFields ?? []).map(({ key }) => key).filter((key) => key.trim());
    const options: [string, string][] = fieldName === 'LIBRARY_FILE_ID'
        ? (context?.serverLibraryFiles ?? []).map(file => [
            `${file.name} — ${file.originalFilename} (#${file.id})`, String(file.id),
        ])
        : [...new Set(names)].map((name) => [name, name]);
    const selected = block.getFieldValue(fieldName) as string | null;
    if (selected && selected !== '__none__' && !options.some(([, value]) => value === selected)) {
        options.push([`${selected} (unavailable)`, selected]);
    }
    if (!options.length || selected === '__none__') {
        const placeholder = fieldName === 'LIBRARY_FILE_ID' ? '(no file selected)'
            : fieldName === 'CONFIG_NAME' ? '(no config selected)' : '(no field selected)';
        options.push([placeholder, '__none__']);
    }
    return options;
}

/** Accept saved missing selections rather than silently substituting another key/file. */
export class ServerContextDropdown extends Blockly.FieldDropdown {
    protected override doClassValidation_(value?: string): string | null {
        return typeof value === 'string' ? value : null;
    }

    override getOptions(useCache = false): Blockly.MenuOption[] {
        const options = super.getOptions(useCache);
        const selected = this.getValue();
        // During deserialization doValueUpdate_ reads cached options after assigning
        // the incoming value. Include it there too, so its label is never stale.
        if (selected && !options.some((option) => option !== 'separator' && option[1] === selected)) {
            options.push([`${selected} (unavailable)`, selected]);
        }
        return options;
    }
}

/** Refresh labels/options only: no workspace reload, undo entry, or field-value change. */
export function setWorkspaceServerContext(workspace: Blockly.Workspace, context: ServerWorkspaceContext): void {
    contexts.set(serverContextOwner(workspace), {
        launchVariables: context.launchVariables ? [...new Set(context.launchVariables)] : undefined,
        serverConfigs: context.serverConfigs?.map(({ name, url }) => ({ name, url })),
        serverConfigFields: context.serverConfigFields?.map(({ key }) => ({ key })),
        serverLibraryFiles: context.serverLibraryFiles?.map(file => ({ ...file })),
    });
    const workspaces = [workspace];
    if (workspace instanceof Blockly.WorkspaceSvg) {
        const flyout = workspace.getFlyout()?.getWorkspace();
        if (flyout) workspaces.push(flyout);
    }
    Blockly.Events.disable();
    try {
        for (const target of workspaces) {
            for (const block of target.getAllBlocks(false)) {
                const fieldName = block.type === 'download_server_config' ? 'CONFIG_NAME'
                    : block.type === 'download_library_file' ? 'LIBRARY_FILE_ID'
                    : block.type === 'get_config_value' ? 'CONFIG_KEY'
                    : block.type === 'get_variable' || block.type === 'assign_variable' ? 'VAR_NAME' : null;
                if (!fieldName) continue;
                const field = block.getField(fieldName);
                if (!(field instanceof Blockly.FieldDropdown)) continue;
                const selected = field.getValue();
                field.setOptions(() => fieldName === 'VAR_NAME' ? workspaceVariableOptions(block) : serverContextOptions(block, fieldName));
                if (selected !== null) field.setValue(selected);
            }
        }
    } finally {
        Blockly.Events.enable();
    }
}
