<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import { getServerConfigContent } from '../api/servers';
import type { ServerConfig } from '../api/servers';
import { X } from 'lucide-vue-next';
import { useServersStore } from '../stores/servers';
import { useAuthStore } from '../stores/auth';
import ConfigContentsEditor from '../components/ConfigContentsEditor.vue';

const route = useRoute();
const router = useRouter();
const store = useServersStore();
const auth = useAuthStore();
const loading = ref(false);
const serverName = ref('');
const placeholderKeys = ref<string[]>([]);
const editingFile = ref<ServerConfig | null>(null);
const fileDraft = ref('');
const fileBaseline = ref('');
const fileRevision = ref<string | null>(null);
const fileMaxBytes = ref(10 * 1024 * 1024);
const fileLoading = ref(false);
const fileSaving = ref(false);
const fileEditorError = ref('');
const fileEditorStatus = ref('');
const fileConflict = ref(false);
const fileHasBom = ref(false);
const fileNewline = ref('\n');
const fileMixedNewlines = ref(false);
let routeGeneration = 0;
let fileReadGeneration = 0;
let ownedDetailReadToken: number | null = null;
const editorHeading = ref<HTMLHeadingElement | null>(null);
const modalSurface = ref<HTMLElement | null>(null);
let restoreSurface: (() => void) | undefined;

function parseId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
const serverId = computed(() => parseId(route.params.id));
const configId = computed(() => parseId(route.params.configId));
const canEditConfig = computed(() => auth.user?.role === 'admin' || auth.user?.role === 'moderator');
const fileDirty = computed(() => fileDraft.value !== fileBaseline.value);
const fileActionsBusy = computed(() => loading.value || fileLoading.value || fileSaving.value);
const fileLimitLabel = computed(() => {
  const bytes = fileMaxBytes.value;
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`;
  if (bytes % 1024 === 0) return `${bytes / 1024} KiB`;
  return `${bytes.toLocaleString()} bytes`;
});
const fileNewlineWarning = computed(() => fileMixedNewlines.value
  ? `This file has mixed line endings. Save file will normalize all line endings to ${fileNewline.value === '\r\n' ? 'CRLF' : fileNewline.value === '\r' ? 'CR' : 'LF'} (the first convention in the loaded file). Download the original before saving if you need to preserve the mixture.`
  : '');
// Textareas normalize newlines. Restore the loaded file's convention and BOM on save.
const fileContent = computed(() => `${fileHasBom.value ? '\uFEFF' : ''}${fileDraft.value.replace(/\r\n|\r|\n/g, fileNewline.value)}`);
const fileBytes = computed(() => new TextEncoder().encode(fileContent.value).byteLength);
const fileLimitError = computed(() => fileBytes.value > fileMaxBytes.value
  ? `File exceeds the ${fileLimitLabel.value} UTF-8 limit. Shorten the contents before saving.` : '');

function releaseDetailRead() {
  if (ownedDetailReadToken !== null) store.invalidateDetailReads(ownedDetailReadToken);
  ownedDetailReadToken = null;
}

function resetFileEditor() {
  fileReadGeneration++;
  fileDraft.value = '';
  fileBaseline.value = '';
  fileRevision.value = null;
  fileMaxBytes.value = 10 * 1024 * 1024;
  fileLoading.value = false;
  fileSaving.value = false;
  fileEditorError.value = '';
  fileEditorStatus.value = '';
  fileConflict.value = false;
  fileHasBom.value = false;
  fileNewline.value = '\n';
  fileMixedNewlines.value = false;
}

function configFileMessage(error: unknown, fallback: string): string {
  return (error as { response?: { data?: { message?: string } } })?.response?.data?.message || fallback;
}

function confirmFileDiscard() {
  if (fileSaving.value) return false;
  return !fileDirty.value || confirm('Discard unsaved config file contents? This cannot be undone.');
}

async function loadFileContents(generation = routeGeneration) {
  const id = serverId.value;
  const fileId = configId.value;
  if (!canEditConfig.value || id === null || fileId === null
    || editingFile.value?.id !== fileId || editingFile.value.serverId !== id) return;
  resetFileEditor();
  const read = ++fileReadGeneration;
  fileLoading.value = true;
  try {
    const result = await getServerConfigContent(id, fileId);
    if (generation !== routeGeneration || read !== fileReadGeneration || !canEditConfig.value) return;
    fileMaxBytes.value = result.maxBytes;
    fileHasBom.value = result.content.startsWith('\uFEFF');
    const text = fileHasBom.value ? result.content.slice(1) : result.content;
    const newlines = text.match(/\r\n|\r|\n/g) ?? [];
    fileNewline.value = newlines[0] ?? '\n';
    fileMixedNewlines.value = new Set(newlines).size > 1;
    fileDraft.value = text.replace(/\r\n|\r/g, '\n');
    fileBaseline.value = fileDraft.value;
    fileRevision.value = result.revision;
  } catch (error: unknown) {
    if (generation !== routeGeneration || read !== fileReadGeneration) return;
    fileEditorError.value = configFileMessage(error, 'Cannot edit this file. Use Download for binary files or files above the editing limit.');
  } finally {
    if (generation === routeGeneration && read === fileReadGeneration) fileLoading.value = false;
  }
}

async function reloadFileContents() {
  if (fileActionsBusy.value || !confirmFileDiscard()) return;
  await loadFileContents();
}

async function saveFileContents() {
  const id = serverId.value;
  const fileId = configId.value;
  if (!canEditConfig.value || id === null || fileId === null || editingFile.value?.id !== fileId
    || editingFile.value.serverId !== id || fileRevision.value === null || fileActionsBusy.value
    || !fileDirty.value || fileLimitError.value || fileConflict.value) return;
  const generation = routeGeneration;
  const content = fileContent.value;
  const draft = fileDraft.value;
  fileSaving.value = true;
  fileEditorError.value = '';
  fileEditorStatus.value = '';
  try {
    const result = await store.saveConfigContent(id, fileId, { content, revision: fileRevision.value });
    if (generation !== routeGeneration || !canEditConfig.value) return;
    fileRevision.value = result.revision;
    editingFile.value = result.config;
    fileBaseline.value = draft;
    fileEditorStatus.value = 'File saved. Future downloads use these contents.';
    fileMixedNewlines.value = false;
  } catch (error: unknown) {
    if (generation !== routeGeneration) return;
    fileConflict.value = (error as { response?: { status?: number } }).response?.status === 409;
    fileEditorError.value = fileConflict.value
      ? 'This file changed since you loaded it. Your draft is preserved. Copy it before reloading the latest contents.'
      : configFileMessage(error, 'Failed to save file. Your draft is preserved; try again.');
  } finally {
    if (generation === routeGeneration) fileSaving.value = false;
  }
}

watch([() => route.params.id, () => route.params.configId, canEditConfig], async () => {
  const generation = ++routeGeneration;
  releaseDetailRead();
  resetFileEditor();
  editingFile.value = null;
  serverName.value = '';
  placeholderKeys.value = [];
  loading.value = false;
  if (!canEditConfig.value) {
    void router.replace(auth.user ? '/' : '/login');
    return;
  }
  const id = serverId.value;
  const fileId = configId.value;
  if (id === null || fileId === null) {
    fileEditorError.value = 'Invalid server or config file id.';
    return;
  }
  loading.value = true;
  try {
    let server = store.current?.id === id && store.current.configs.some((item) => item.id === fileId && item.serverId === id)
      ? store.current : null;
    if (!server) {
      const request = store.fetchServer(id);
      ownedDetailReadToken = store.getDetailReadToken();
      server = await request;
    }
    if (generation !== routeGeneration || !canEditConfig.value) return;
    const file = server?.id === id ? server.configs.find((item) => item.id === fileId && item.serverId === id) : undefined;
    if (!file) {
      fileEditorError.value = 'Server or config file not found.';
      return;
    }
    serverName.value = server!.name;
    placeholderKeys.value = [...(server!.serverConfigFields ?? []).map(field => field.key), ...Object.keys(server!.serverConfig ?? {})];
    editingFile.value = file;
    await loadFileContents(generation);
  } catch (error: unknown) {
    if (generation === routeGeneration) fileEditorError.value = configFileMessage(error, 'Failed to load config file.');
  } finally {
    if (generation === routeGeneration) loading.value = false;
  }
}, { immediate: true, flush: 'sync' });

onBeforeRouteLeave(confirmFileDiscard);
onBeforeRouteUpdate((to, from) => {
  if (fileSaving.value) return false;
  return to.params.id === from.params.id && to.params.configId === from.params.configId
    ? true : confirmFileDiscard();
});
function guardFileUnload(event: BeforeUnloadEvent) {
  if (!fileDirty.value && !fileSaving.value) return;
  event.preventDefault();
  event.returnValue = '';
}
function saveFileOnShortcut(event: KeyboardEvent) {
  if ((!event.ctrlKey && !event.metaKey) || event.key.toLowerCase() !== 's') return;
  event.preventDefault();
  void saveFileContents();
}
function containDialogFocus(event: KeyboardEvent) {
  if (event.key !== 'Tab' || event.defaultPrevented || !modalSurface.value) return;
  const focusable = Array.from(modalSurface.value.querySelectorAll<HTMLElement>(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
  )).filter((element) => element.getClientRects().length > 0);
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  const target = event.target as Node | null;
  if (event.shiftKey && (target === editorHeading.value || (target && first.contains(target)))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && target && last.contains(target)) {
    event.preventDefault();
    first.focus();
  }
}
onMounted(() => {
  window.addEventListener('beforeunload', guardFileUnload);
  window.addEventListener('keydown', saveFileOnShortcut);
  // The teleported dialog must escape the inert app shell.
  const app = document.getElementById('app');
  const wasInert = app?.inert ?? false;
  const previousFocus = document.activeElement;
  const roots = [document.documentElement, document.body];
  const hadScrollLock = roots.map(root => root.classList.contains('overflow-hidden'));
  roots.forEach(root => root.classList.add('overflow-hidden'));
  if (app) app.inert = true;
  editorHeading.value?.focus({ preventScroll: true });
  restoreSurface = () => {
    roots.forEach((root, index) => {
      if (!hadScrollLock[index]) root.classList.remove('overflow-hidden');
    });
    if (app) app.inert = wasInert;
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected && !previousFocus.closest('[inert]')) {
      previousFocus.focus({ preventScroll: true });
    }
  };
});
onUnmounted(() => {
  routeGeneration++;
  fileReadGeneration++;
  releaseDetailRead();
  window.removeEventListener('beforeunload', guardFileUnload);
  window.removeEventListener('keydown', saveFileOnShortcut);
  restoreSurface?.();
});
</script>

<template>
  <!-- Deliberate route layout exception: CodeMirror owns the only scrolling viewport. -->
  <Teleport to="body">
    <main ref="modalSurface" role="dialog" aria-modal="true" class="fixed inset-0 z-50 flex min-h-0 flex-col overflow-hidden bg-base-100" aria-labelledby="config-editor-heading" @keydown="containDialogFocus">
      <header class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-base-300 px-3 py-2 sm:px-4">
        <div class="min-w-0 flex-1 basis-40">
          <h1 id="config-editor-heading" ref="editorHeading" tabindex="-1" class="truncate font-mono text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" :title="editingFile?.filename">{{ editingFile?.filename ?? 'Edit config file' }}</h1>
          <p v-if="serverName" class="truncate text-xs opacity-70" :title="serverName">{{ serverName }}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span v-if="fileDirty" class="text-xs opacity-70">Unsaved changes</span>
          <router-link :to="serverId === null ? '/servers' : `/servers/${serverId}`" class="btn btn-sm btn-ghost btn-square" aria-label="Close editor" title="Close editor">
            <X :size="18" aria-hidden="true" /><span class="sr-only">Back to server</span>
          </router-link>
          <a v-if="editingFile && auth.user?.role === 'admin'" :href="editingFile.url" download class="btn btn-sm btn-outline" :aria-label="`Download ${editingFile.name}`">Download</a>
          <button v-if="editingFile && canEditConfig" type="button" class="btn btn-sm btn-outline" :disabled="fileActionsBusy" @click="reloadFileContents">Reload latest</button>
          <button v-if="fileRevision !== null && canEditConfig" type="submit" form="config-contents-form" class="btn btn-sm btn-primary" :disabled="fileActionsBusy || !fileDirty || !!fileLimitError || fileConflict">
            <span v-if="fileSaving" class="loading loading-spinner loading-xs" aria-hidden="true"></span>
            Save file
          </button>
        </div>
      </header>
      <section v-if="canEditConfig" class="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden" :aria-busy="loading || fileLoading || fileSaving">
        <p v-if="fileNewlineWarning" role="status" class="alert alert-warning shrink-0 py-2 text-sm">{{ fileNewlineWarning }}</p>
        <p v-if="loading || fileLoading" role="status" class="flex shrink-0 items-center gap-2 text-sm"><span class="loading loading-spinner loading-xs" aria-hidden="true"></span>Loading contents...</p>
        <div v-if="fileEditorError" role="alert" class="alert alert-error shrink-0 py-2 text-sm">{{ fileEditorError }}</div>
        <form v-if="fileRevision !== null" id="config-contents-form" class="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden" @submit.prevent="saveFileContents">
        <fieldset :disabled="fileSaving" class="m-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-0 p-0">
          <ConfigContentsEditor
            :model-value="fileDraft"
            @update:model-value="fileDraft = String($event); fileEditorStatus = ''"
            id="config-file-contents"
            label="File contents"
            :filename="editingFile?.filename ?? ''"
            :placeholder-keys="placeholderKeys"
            :disabled="fileSaving"
            :error="fileLimitError"
          />
        </fieldset>
        <p v-if="fileEditorStatus" role="status" class="shrink-0 text-sm">{{ fileEditorStatus }}</p>
      </form>
    </section>
    </main>
  </Teleport>
</template>
