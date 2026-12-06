<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { autocompletion } from '@codemirror/autocomplete';
import { configEditorLanguageExtension, configPlaceholderCompletion, detectConfigEditorLanguage, shouldUsePlainText } from '../utils/config-contents-editor';

const props = withDefaults(defineProps<{
  modelValue: string;
  filename: string;
  disabled?: boolean;
  id: string;
  label: string;
  error?: string;
  placeholderKeys?: string[];
}>(), { disabled: false, error: '', placeholderKeys: () => [] });
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const host = ref<HTMLDivElement | null>(null);
const fallback = ref(shouldUsePlainText(props.modelValue));
const helpId = computed(() => `${props.id}-help`);
const errorId = computed(() => `${props.id}-error`);
const syntax = new Compartment();
const editing = new Compartment();
const accessibility = new Compartment();
const completion = new Compartment();
let view: EditorView | undefined;
let currentValue = props.modelValue;

// CodeMirror owns its DOM, like Blockly: Vue owns only the adapter host and lifecycle.
const theme = EditorView.theme({
  '&': { height: '100%', minHeight: '0', backgroundColor: 'oklch(var(--b1))', color: 'oklch(var(--bc))' },
  '&.cm-focused': { outline: '2px solid oklch(var(--p))', outlineOffset: '2px' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '0.875rem' },
  '.cm-content': { padding: '0.75rem 0', caretColor: 'oklch(var(--bc))' },
  '.cm-line': { padding: '0 0.75rem' },
  '.cm-gutters': { backgroundColor: 'oklch(var(--b2))', color: 'oklch(var(--bc) / 0.7)', borderRight: '1px solid oklch(var(--b3))' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'oklch(var(--p) / 0.22)' },
  '.cm-cursor': { borderLeftColor: 'oklch(var(--bc))' },
  '.cm-tooltip.cm-tooltip-autocomplete': { backgroundColor: 'oklch(var(--b2))', color: 'oklch(var(--bc))', border: '1px solid oklch(var(--bc) / 0.35)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'oklch(var(--p))', color: 'oklch(var(--pc))' },
  '.cm-completionDetail': { opacity: '1', fontStyle: 'normal', marginLeft: '0.75em' },
});
const highlighting = HighlightStyle.define([
  { tag: [tags.string, tags.special(tags.string)], color: 'oklch(var(--bc))' },
  // Mix with body text to keep light-theme accent tokens legible as small code text.
  { tag: [tags.propertyName, tags.attributeName], color: 'color-mix(in oklch, oklch(var(--bc)) 60%, oklch(var(--p)))' },
  { tag: [tags.keyword, tags.bool, tags.null, tags.tagName], color: 'color-mix(in oklch, oklch(var(--bc)) 60%, oklch(var(--s)))' },
  { tag: [tags.number, tags.atom], color: 'color-mix(in oklch, oklch(var(--bc)) 60%, oklch(var(--a)))' },
  { tag: tags.comment, color: 'oklch(var(--bc) / 0.7)', fontStyle: 'italic' },
]);
function languageExtension(plain: boolean) {
  return plain ? [] : configEditorLanguageExtension(detectConfigEditorLanguage(props.filename));
}
function editingExtension() {
  return [EditorState.readOnly.of(props.disabled), EditorView.editable.of(!props.disabled)];
}
function accessibilityExtension() {
  return EditorView.contentAttributes.of({
    id: props.id,
    'aria-labelledby': `${props.id}-label`,
    'aria-describedby': `${helpId.value}${props.error ? ` ${errorId.value}` : ''}`,
    'aria-invalid': props.error ? 'true' : 'false',
    'aria-readonly': props.disabled ? 'true' : 'false',
    tabindex: '0',
    spellcheck: 'false',
    autocapitalize: 'off',
    autocorrect: 'off',
  });
}
function createState(value: string) {
  const plain = shouldUsePlainText(value);
  fallback.value = plain;
  return EditorState.create({
    doc: value,
    extensions: [
      lineNumbers(), history(), keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      theme, syntaxHighlighting(highlighting),
      syntax.of(languageExtension(plain)), editing.of(editingExtension()), accessibility.of(accessibilityExtension()),
      completion.of(autocompletion({ override: [configPlaceholderCompletion(props.placeholderKeys)] })),
      // Reconfigure syntax in the same transaction; retain selection and undo across safety transitions.
      EditorState.transactionExtender.of(transaction => {
        if (!transaction.docChanged) return null;
        const before = shouldUsePlainText(transaction.startState.doc);
        const after = shouldUsePlainText(transaction.newDoc);
        return before === after ? null : { effects: syntax.reconfigure(languageExtension(after)) };
      }),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return;
        fallback.value = shouldUsePlainText(update.state.doc);
        currentValue = update.state.doc.toString();
        emit('update:modelValue', currentValue);
      }),
    ],
  });
}
onMounted(() => {
  if (host.value) view = new EditorView({ state: createState(props.modelValue), parent: host.value });
});
watch(() => props.modelValue, value => {
  if (value === currentValue) return; // A v-model echo must not reset cursor or history.
  currentValue = value;
  view?.setState(createState(value)); // A genuine external load abandons the previous document's undo.
});
watch(() => props.filename, () => {
  if (view) view.dispatch({ effects: syntax.reconfigure(languageExtension(shouldUsePlainText(view.state.doc))) });
});
watch(() => props.disabled, () => view?.dispatch({ effects: editing.reconfigure(editingExtension()) }));
watch(() => props.placeholderKeys, keys => view?.dispatch({ effects: completion.reconfigure(autocompletion({ override: [configPlaceholderCompletion(keys)] })) }), { deep: true });
watch(() => [props.id, props.error, props.disabled], () => view?.dispatch({ effects: accessibility.reconfigure(accessibilityExtension()) }));
onBeforeUnmount(() => { view?.destroy(); view = undefined; });
</script>

<template>
  <div class="form-control flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-hidden">
    <label :id="`${id}-label`" :for="id" class="sr-only" @click="view?.focus()">{{ label }}</label>
    <div ref="host" class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base-100 [&>.cm-editor]:flex-1" :class="{ 'ring-1 ring-inset ring-error': error }" />
    <p :id="helpId" class="sr-only">Press Escape, then Tab or Shift+Tab to leave the editor.</p>
    <p v-if="fallback" class="shrink-0 text-xs opacity-70">Syntax highlighting paused for large contents or long lines.</p>
    <p v-if="error" :id="errorId" class="label-text-alt shrink-0 text-error text-sm" role="alert">{{ error }}</p>
  </div>
</template>
