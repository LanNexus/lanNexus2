export type ScriptOperation = 'install' | 'uninstall' | 'play' | 'join' | 'stop' | 'query';

export function validateWorkspaceOperation(state: unknown, operation?: ScriptOperation): void {
    if (operation !== 'join') return;
    const pending: unknown[] = [state];
    const visited = new Set<object>();
    while (pending.length > 0) {
        const value = pending.pop();
        if (!value || typeof value !== 'object' || visited.has(value)) continue;
        visited.add(value);
        if ('type' in value && value.type === 'get_or_start_server') {
            throw new Error('Join Server workspaces cannot contain Get or Start Server blocks');
        }
        pending.push(...Object.values(value));
    }
}