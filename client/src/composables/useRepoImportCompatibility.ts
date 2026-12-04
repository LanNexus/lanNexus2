import { onScopeDispose, ref, watch, type Ref } from 'vue';
import { getRepoImportCompatibility, type RepoImportCompatibility } from '../api/repos';

type Item = { id: string; name: string; size: number };

export function useRepoImportCompatibility<T extends Item>(
  repoId: Readonly<Ref<number>>,
  routeKey: () => string,
  session: () => string,
  kind: 'game' | 'server',
  start: (repoId: number, item: T) => Promise<boolean>,
  onStarted: (item: T) => void,
) {
  const pending = ref<{ repoId: number; item: T; compatibility: RepoImportCompatibility } | null>(null);
  const busyId = ref<string | null>(null);
  const error = ref('');
  let generation = 0;

  function cancel() {
    generation++;
    pending.value = null;
    busyId.value = null;
  }

  watch([repoId, routeKey, session], () => { cancel(); error.value = ''; }, { flush: 'sync' });
  onScopeDispose(cancel);

  async function begin(id: number, item: T, request: number) {
    pending.value = null;
    try {
      const started = await start(id, item);
      if (started && request === generation) onStarted(item);
    } catch (exception: any) {
      if (request === generation) {
        error.value = exception?.response?.data?.message || 'Could not confirm the import started. Check import status before retrying.';
      }
    } finally {
      if (request === generation) busyId.value = null;
    }
  }

  async function check(item: T, selectedRepoId = repoId.value) {
    if (busyId.value !== null) return;
    const id = selectedRepoId;
    const request = ++generation;
    busyId.value = item.id;
    error.value = '';
    try {
      const compatibility = await getRepoImportCompatibility(id, kind, item.id);
      if (request !== generation) return;
      if (compatibility.status === 'compatible') {
        await begin(id, item, request);
      } else {
        pending.value = { repoId: id, item, compatibility };
      }
    } catch (exception: any) {
      if (request === generation) {
        const message = exception?.response?.data?.message || 'Could not check version compatibility.';
        error.value = `${message} Import was not started.`;
        busyId.value = null;
      }
    }
  }

  async function confirm() {
    const selection = pending.value;
    if (!selection) return;
    await begin(selection.repoId, selection.item as T, generation);
  }

  return { pending, busyId, error, check, confirm, cancel };
}