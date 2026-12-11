export type ScriptOperation = 'install' | 'uninstall' | 'prePlay' | 'play' | 'join' | 'stop' | 'query';

export function getLaunchVariables(state: unknown): string[] {
    const workspace = state as { blocks?: { blocks?: Array<Record<string, any>> } } | null;
    let block = workspace?.blocks?.blocks?.find((candidate) => candidate.type === 'start_block');
    const names = new Set<string>();
    const visited = new Set<object>();
    while (block && !visited.has(block)) {
        visited.add(block);
        const enabled = block.enabled !== false && block.disabled !== true && !block.disabledReasons?.length;
        if (enabled && block.type === 'set_variable') {
            const name = block.fields?.VAR_NAME;
            if (typeof name === 'string' && /^[A-Za-z_$][\w$]*$/.test(name.trim())) names.add(name.trim());
        }
        block = block.next?.block;
    }
    return [...names];
}

export function validateWorkspaceOperation(state: unknown, operation?: ScriptOperation): void {
    if (operation !== 'join' && operation !== 'prePlay') return;
    const pending: unknown[] = [state];
    const visited = new Set<object>();
    while (pending.length > 0) {
        const value = pending.pop();
        if (!value || typeof value !== 'object' || visited.has(value)) continue;
        visited.add(value);
        if ('type' in value && value.type === 'get_or_start_server') {
            throw new Error(`${operation === 'prePlay' ? 'Before Launch' : 'Join Server'} workspaces cannot contain Get or Start Server blocks`);
        }
        pending.push(...Object.values(value));
    }
}