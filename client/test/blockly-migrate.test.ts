import { expect, test } from 'bun:test';
import { migrateBlocklyState } from '../src/blocky/migrate';

function textComposeShadow(value = '') {
  return {
    type: 'text_compose',
    id: Math.random().toString(36).slice(2),
    extraState: { itemCount: 1 },
    inputs: {
      VALUE_INPUT: {
        shadow: { type: 'text_literal', id: Math.random().toString(36).slice(2), fields: { VALUE: value } },
      },
    },
  };
}

/** Stale find_replace_in_file state as stored before the input rename. */
function staleFindReplace() {
  return {
    type: 'find_replace_in_file',
    id: 'fr1',
    inputs: {
      PATH: { shadow: textComposeShadow('/games') },
      NAME: { shadow: textComposeShadow('server.cfg') },
      FIND: { shadow: textComposeShadow('old') },
      REPLACE: { shadow: textComposeShadow('new') },
    },
  };
}

test('renames stale find_replace_in_file inputs', () => {
  const state = { blocks: { languageVersion: 0, blocks: [staleFindReplace()] } };
  const migrated = migrateBlocklyState(state) as {
    blocks: { blocks: [{ inputs: Record<string, unknown> }] };
  };
  const inputs = migrated.blocks.blocks[0].inputs;
  expect(Object.keys(inputs).sort()).toEqual(['FILENAME', 'KEY', 'PATH', 'VALUE']);
  expect(inputs.NAME).toBeUndefined();
  expect(inputs.FIND).toBeUndefined();
  expect(inputs.REPLACE).toBeUndefined();
});

test('preserves the migrated input payloads', () => {
  const state = { blocks: { languageVersion: 0, blocks: [staleFindReplace()] } };
  const migrated = migrateBlocklyState(state) as {
    blocks: { blocks: [{ inputs: Record<string, { shadow: { inputs: { VALUE_INPUT: { shadow: { fields: { VALUE: string } } } } } }> }] };
  };
  const inputs = migrated.blocks.blocks[0].inputs;
  expect(inputs.FILENAME.shadow.inputs.VALUE_INPUT.shadow.fields.VALUE).toBe('server.cfg');
  expect(inputs.KEY.shadow.inputs.VALUE_INPUT.shadow.fields.VALUE).toBe('old');
  expect(inputs.VALUE.shadow.inputs.VALUE_INPUT.shadow.fields.VALUE).toBe('new');
});

test('migrates blocks nested in next chains and inputs', () => {
  const inner = staleFindReplace();
  inner.id = 'inner';
  const state = {
    blocks: {
      languageVersion: 0,
      blocks: [
        {
          type: 'start_block',
          id: 'start',
          next: { block: { type: 'run_block', id: 'run', next: { block: staleFindReplace() } } },
        },
      ],
    },
  };
  const migrated = migrateBlocklyState(state) as {
    blocks: { blocks: [{ next: { block: { next: { block: { inputs: Record<string, unknown> } } } } }] };
  };
  const inputs = migrated.blocks.blocks[0].next.block.next.block.inputs;
  expect(inputs.FILENAME).toBeDefined();
  expect(inputs.KEY).toBeDefined();
  expect(inputs.VALUE).toBeDefined();
  expect(inputs.NAME).toBeUndefined();
});

test('does not overwrite inputs that already use the new names', () => {
  const block = staleFindReplace() as { inputs: Record<string, unknown> };
  // Mixed state: KEY already saved by the new catalog, FIND still stale.
  const freshKey = { shadow: textComposeShadow('fresh-key') };
  block.inputs.KEY = freshKey;
  const state = { blocks: { languageVersion: 0, blocks: [block] } };
  const migrated = migrateBlocklyState(state) as {
    blocks: { blocks: [{ inputs: Record<string, unknown> }] };
  };
  const inputs = migrated.blocks.blocks[0].inputs;
  expect(inputs.KEY).toEqual(freshKey);
  expect(inputs.FIND).toBeUndefined();
});

test('leaves other block types untouched', () => {
  const block = { type: 'create_file', id: 'cf1', inputs: { NAME: { shadow: textComposeShadow('x') } } };
  const state = { blocks: { languageVersion: 0, blocks: [block] } };
  const migrated = migrateBlocklyState(state) as typeof state;
  expect(migrated.blocks.blocks[0]).toEqual(block);
});

test('returns the original object when there are no workspace blocks', () => {
  const empty = {};
  expect(migrateBlocklyState(empty)).toBe(empty);
  const noBlocks = { blocks: { languageVersion: 0 } } as Record<string, unknown>;
  expect(migrateBlocklyState(noBlocks)).toBe(noBlocks);
});

test('does not mutate the input state', () => {
  const stale = staleFindReplace();
  const state = { blocks: { languageVersion: 0, blocks: [stale] } };
  migrateBlocklyState(state);
  expect(Object.keys(stale.inputs).sort()).toEqual(['FIND', 'NAME', 'PATH', 'REPLACE']);
});
