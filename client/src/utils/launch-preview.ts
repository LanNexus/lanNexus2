type SavedBlock = {
  type?: string;
  id?: string;
  next?: { block?: SavedBlock };
  [key: string]: unknown;
};

type SavedWorkspace = Record<string, unknown> & {
  blocks?: { blocks?: SavedBlock[]; [key: string]: unknown };
};

export function combinedLaunchWorkspace(
  hook: Record<string, unknown> | null | undefined,
  launch: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  const preparation = hook ? JSON.parse(JSON.stringify(hook)) as SavedWorkspace : null;
  const command = launch ? JSON.parse(JSON.stringify(launch)) as SavedWorkspace : null;
  const hookStart = preparation?.blocks?.blocks?.find(block => block.type === 'start_block');
  const launchStart = command?.blocks?.blocks?.find(block => block.type === 'start_block');
  if (!hookStart?.next?.block || !launchStart?.next?.block) return null;

  let tail = hookStart;
  while (tail.next?.block) tail = tail.next.block;
  tail.next = launchStart.next;

  let nextId = 0;
  function assignIds(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const block = value as SavedBlock;
    if (typeof block.type === 'string') block.id = `launch-preview-${nextId++}`;
    Object.values(value).forEach(assignIds);
  }
  const result = { blocks: { ...preparation?.blocks, blocks: [hookStart] } };
  assignIds(result);
  return result;
}