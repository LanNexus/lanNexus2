<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { javascript } from '@codemirror/legacy-modes/mode/javascript';
import { tags } from '@lezer/highlight';

const props = defineProps<{ code: string; label: string }>();
const host = ref<HTMLDivElement | null>(null);
let view: EditorView | undefined;

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: '#282a36', color: '#f8f8f2' },
  '&.cm-focused': { outline: '2px solid #bd93f9', outlineOffset: '-2px' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '0.875rem' },
  '.cm-content': { padding: '0.75rem 0', caretColor: '#f8f8f2' },
  '.cm-line': { padding: '0 0.75rem' },
  '.cm-gutters': { backgroundColor: '#282a36', color: '#6272a4', borderRight: '1px solid #44475a' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#44475a' },
}, { dark: true });

const highlighting = HighlightStyle.define([
  { tag: tags.comment, color: '#6272a4', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.operatorKeyword], color: '#ff79c6' },
  { tag: [tags.string, tags.special(tags.string)], color: '#f1fa8c' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#bd93f9' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#50fa7b' },
  { tag: [tags.typeName, tags.className], color: '#8be9fd' },
]);

onMounted(() => {
  if (!host.value) return;
  view = new EditorView({
    parent: host.value,
    state: EditorState.create({
      doc: props.code,
      extensions: [
        lineNumbers(), StreamLanguage.define(javascript), theme, syntaxHighlighting(highlighting),
        EditorState.readOnly.of(true), EditorView.editable.of(false),
        EditorView.contentAttributes.of({ 'aria-label': props.label, 'aria-readonly': 'true', tabindex: '0' }),
      ],
    }),
  });
});

watch(() => props.code, code => {
  if (view && view.state.doc.toString() !== code) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code } });
  }
});

onBeforeUnmount(() => { view?.destroy(); view = undefined; });
</script>

<template>
  <div ref="host" class="h-full min-w-0" />
</template>