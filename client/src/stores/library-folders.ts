import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  createLibraryFolder, deleteLibraryFolder, importBrowserLibraryFolders, listLibraryFolders, renameLibraryFolder,
  type BrowserLibraryFolder, type LibraryFolder,
} from '../api/library-files';

const legacyStorageKey = 'lannexus.file-library.folders';

export function parseLibraryFolderId(value: unknown) {
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

function readLegacyFolders() {
  try {
    const raw = window.localStorage.getItem(legacyStorageKey);
    const data: unknown = JSON.parse(raw ?? '[]');
    const folders: BrowserLibraryFolder[] = Array.isArray(data) ? data
      .filter(folder => folder && typeof folder.name === 'string' && Array.isArray(folder.fileIds))
      .map(folder => ({ name: folder.name, fileIds: folder.fileIds as number[] })) : [];
    return { raw, folders };
  } catch {
    return { raw: null, folders: [] };
  }
}

export const useLibraryFoldersStore = defineStore('library-folders', () => {
  const folders = ref<LibraryFolder[]>([]);
  const loading = ref(false);
  const loadError = ref(false);
  const hasBrowserFolders = ref(readLegacyFolders().folders.length > 0);
  let requestId = 0;

  const tree = computed(() => {
    const sorted = [...folders.value].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    const children = new Map<number | null, LibraryFolder[]>();
    for (const folder of sorted) {
      const siblings = children.get(folder.parentId) ?? [];
      siblings.push(folder);
      children.set(folder.parentId, siblings);
    }
    const result: (LibraryFolder & { depth: number; path: string })[] = [];
    function append(parentId: number | null, depth: number, path: string) {
      for (const folder of children.get(parentId) ?? []) {
        const folderPath = path ? `${path} / ${folder.name}` : folder.name;
        result.push({ ...folder, depth, path: folderPath });
        append(folder.id, depth + 1, folderPath);
      }
    }
    append(null, 0, '');
    return result;
  });

  async function load() {
    const id = ++requestId;
    loading.value = true;
    loadError.value = false;
    try {
      const items = await listLibraryFolders();
      if (id === requestId) folders.value = items;
    } catch {
      if (id === requestId) loadError.value = true;
    } finally {
      if (id === requestId) loading.value = false;
    }
  }

  async function saveFolder(name: string, { id, parentId }: { id?: number; parentId?: number } = {}) {
    const saved = id ? await renameLibraryFolder(id, name) : await createLibraryFolder(name, parentId ?? null);
    await load();
    return saved.id;
  }

  async function removeFolder(id: number) {
    await deleteLibraryFolder(id);
    await load();
  }

  async function importBrowserFolders() {
    const { raw, folders: local } = readLegacyFolders();
    if (!local.length) {
      hasBrowserFolders.value = false;
      return;
    }
    await importBrowserLibraryFolders(local);
    try {
      if (window.localStorage.getItem(legacyStorageKey) === raw) window.localStorage.removeItem(legacyStorageKey);
    } catch { /* Import is already saved on the server. */ }
    const remaining = readLegacyFolders();
    hasBrowserFolders.value = remaining.raw !== raw && remaining.folders.length > 0;
    await load();
  }

  return { folders, tree, loading, loadError, hasBrowserFolders, load, saveFolder, removeFolder, importBrowserFolders };
});
