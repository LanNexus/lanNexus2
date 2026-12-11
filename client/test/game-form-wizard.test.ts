import { beforeEach, expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useGamesStore } from '../src/stores/games';
import { DEFAULT_SERVER_CONFIGS } from '../src/blocky';
import { getGameLaunchCommand } from '../src/api/games';

// Exercise the actual SFC setup without rendering Blockly/artwork children,
// mirroring game-form-files.test.ts. Panels are absent here, so step
// validation uses its non-DOM fallback (required Basics fields).
const source = await Bun.file(new URL('../src/components/GameForm.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'game-form-wizard', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');

// A workspace carrying __invalid fails Join validation so the wizard's
// script-error step jump can be observed without a real Blockly workspace.
function validateWorkspaceOperation(workspace: Record<string, unknown>) {
  if (workspace && (workspace as { __invalid?: boolean }).__invalid) {
    throw new Error('Invalid join workspace');
  }
}

const component = new Function(
  '_defineComponent', 'ref', 'computed', 'useGamesStore', 'DEFAULT_SERVER_CONFIGS',
  'ArtworkPicker', 'FormField', 'RunScripts', 'LibraryFileAttachments', 'validateWorkspaceOperation', 'getGameLaunchCommand',
  `${javascript}\nreturn component;`,
)(defineComponent, ref, computed, useGamesStore, DEFAULT_SERVER_CONFIGS, {}, {}, {}, {}, validateWorkspaceOperation, getGameLaunchCommand);

beforeEach(() => setActivePinia(createPinia()));

function setup(props: Record<string, unknown> = { wizard: true }) {
  let payload: Record<string, unknown> | null = null;
  const state = component.setup(props, {
    expose() {},
    emit(event: string, value: Record<string, unknown>) {
      if (event === 'submit') payload = value;
    },
  });
  return { state, submitted: () => payload };
}

function fillBasics(state: any) {
  state.form.value.name = 'Test Game';
  state.form.value.type = 'FPS';
}

// Advance through every step via Next so all steps become visited.
function goToLast(state: any) {
  fillBasics(state);
  for (let i = 0; i < 4; i++) state.nextStep();
}

test('wizard exposes five ordered steps and starts on Basics', () => {
  const { state } = setup();
  expect(state.wizardSteps.map((step: { label: string }) => step.label))
    .toEqual(['Basics', 'Images', 'Archive', 'Details', 'Scripts']);
  expect(state.currentStep.value).toBe(0);
});

test('Next is blocked while required Basics fields are empty', () => {
  const { state } = setup();
  state.nextStep();
  expect(state.currentStep.value).toBe(0);
  state.form.value.name = 'Test Game';
  state.nextStep();
  expect(state.currentStep.value).toBe(0); // type still missing
  fillBasics(state);
  state.nextStep();
  expect(state.currentStep.value).toBe(1);
});

test('Prev clamps at the first step and Next clamps at the last', () => {
  const { state } = setup();
  state.prevStep();
  expect(state.currentStep.value).toBe(0);
  fillBasics(state);
  for (let i = 0; i < 10; i++) state.nextStep();
  expect(state.currentStep.value).toBe(state.wizardSteps.length - 1);
});

test('the steps header only jumps to steps already visited', () => {
  const { state } = setup();
  // Unvisited steps are locked.
  state.goToStep(4);
  expect(state.currentStep.value).toBe(0);
  expect(state.furthestStep.value).toBe(0);
  // Advance to visit steps 1 and 2.
  fillBasics(state);
  state.nextStep();
  state.nextStep();
  expect(state.currentStep.value).toBe(2);
  expect(state.furthestStep.value).toBe(2);
  // Backwards jumps to visited steps work, like Prev.
  state.goToStep(0);
  expect(state.currentStep.value).toBe(0);
  // Forward jumps may revisit visited steps but not go beyond them.
  state.goToStep(2);
  expect(state.currentStep.value).toBe(2);
  state.goToStep(3);
  expect(state.currentStep.value).toBe(2);
  // Clamping still applies within the visited range.
  state.goToStep(-3);
  expect(state.currentStep.value).toBe(0);
});

test('a blocked Next does not unlock the next step but visited steps stay reachable', () => {
  const { state } = setup();
  // Basics invalid: Next is blocked and step 1 stays locked.
  state.nextStep();
  expect(state.currentStep.value).toBe(0);
  expect(state.furthestStep.value).toBe(0);
  state.goToStep(1);
  expect(state.currentStep.value).toBe(0);
  // Visit step 1, return to Basics, then empty the required name again.
  fillBasics(state);
  state.nextStep();
  expect(state.currentStep.value).toBe(1);
  state.goToStep(0);
  state.form.value.name = '';
  state.nextStep();
  expect(state.currentStep.value).toBe(0);
  // Step 1 was already visited, so it remains reachable despite the blocked Next.
  state.goToStep(1);
  expect(state.currentStep.value).toBe(1);
});

test('saving from an invalid step jumps back to it and does not emit', () => {
  const { state, submitted } = setup();
  goToLast(state);
  expect(state.currentStep.value).toBe(4);
  // Empty a required Basics field, then save from the last step.
  state.form.value.name = '';
  state.onFormSubmit();
  expect(state.currentStep.value).toBe(0);
  expect(submitted()).toBeNull();
  fillBasics(state);
  state.onFormSubmit();
  expect(submitted()).toMatchObject({ name: 'Test Game', type: 'FPS', platform: 'archive' });
});

test('a Join workspace failure surfaces on the Scripts step', () => {
  const { state, submitted } = setup();
  fillBasics(state);
  state.blockly.value.join = { __invalid: true };
  state.onFormSubmit();
  expect(state.scriptError.value).toBe('Invalid join workspace');
  expect(state.currentStep.value).toBe(state.wizardSteps.length - 1);
  expect(submitted()).toBeNull();
});

test('non-wizard mode keeps the single-page submit behavior', () => {
  const { state, submitted } = setup({});
  expect(state.currentStep.value).toBe(0);
  state.onFormSubmit();
  // No wizard gating: the payload is emitted exactly like the legacy form.
  expect(submitted()).toMatchObject({ name: '', platform: 'archive' });
});
