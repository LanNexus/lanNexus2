import { defineStore } from 'pinia';
import { onScopeDispose, ref, watch } from 'vue';
import { listRepoImports, startRepoImport, type RepoImportJob, type RepoImportUpdate, type RepoRevisionSelection } from '../api/repos';
import { wsService } from '../services/websocket';
import { useAuthStore } from './auth';

export const useRepoImportsStore = defineStore('repoImports', () => {
  const auth = useAuthStore();
  const jobs = ref<RepoImportJob[]>([]);
  const pending = ref(new Set<string>());
  const dismissed = ref(new Set<string>());
  const connected = ref(wsService.connected);
  const syncError = ref(false);
  const restarted = ref(false);
  let instanceId: string | null = null;
  let instanceGeneration = 0;
  let authGeneration = 0;
  let snapshotRequest = 0;

  function setInstance(next: string) {
    if (instanceId === next) return;
    if (instanceId && jobs.value.some(job => job.status === 'running')) restarted.value = true;
    instanceId = next;
    instanceGeneration++;
    jobs.value = [];
    dismissed.value.clear();
  }

  function merge(job: RepoImportJob) {
    const index = jobs.value.findIndex(item => item.id === job.id);
    const previous = jobs.value[index];
    if (previous) {
      if (previous.revision < job.revision) jobs.value[index] = job;
      return;
    }
    jobs.value.unshift(job);
    // Keep the same bounded history as the API between snapshots.
    if (jobs.value.length > 100) {
      const oldestTerminal = jobs.value.findLastIndex(item => item.status !== 'running');
      if (oldestTerminal >= 0) {
        const [removed] = jobs.value.splice(oldestTerminal, 1);
        if (removed) dismissed.value.delete(removed.id);
      }
    }
  }

  async function refresh() {
    if (auth.user?.role !== 'admin') return;
    const request = ++snapshotRequest;
    const generation = instanceGeneration;
    const revisions = new Map(jobs.value.map(job => [job.id, job.revision]));
    try {
      const snapshot = await listRepoImports();
      if (request !== snapshotRequest) return;
      if (generation !== instanceGeneration && snapshot.instanceId !== instanceId) return;
      setInstance(snapshot.instanceId);
      const retained = new Set(snapshot.items.map(job => job.id));
      jobs.value = jobs.value.filter(job => {
        if (retained.has(job.id) || revisions.get(job.id) !== job.revision) return true;
        dismissed.value.delete(job.id);
        return false;
      });
      // Keep server admission order, and keep events that arrived after the
      // snapshot was requested if they aren't represented in its history.
      const live = new Map(jobs.value.map(job => [job.id, job]));
      jobs.value = [
        ...jobs.value.filter(job => !retained.has(job.id)),
        ...snapshot.items.map(job => {
          const current = live.get(job.id);
          return current && current.revision > job.revision ? current : job;
        }),
      ];
      syncError.value = false;
    } catch {
      if (request === snapshotRequest) syncError.value = true;
    }
  }

  function onUpdate(payload: unknown) {
    if (auth.user?.role !== 'admin') return;
    const update = payload as RepoImportUpdate;
    if (!update?.instanceId || !update.job?.id) return;
    setInstance(update.instanceId);
    merge(update.job);
  }

  function isImporting(repoId: number, kind: RepoImportJob['kind'], remoteId: string) {
    return pending.value.has(`${repoId}:${kind}:${remoteId}`) || jobs.value.some(job =>
      job.repoId === repoId && job.kind === kind && job.remoteId === remoteId && job.status === 'running',
    );
  }

  async function start(repoId: number, kind: RepoImportJob['kind'], item: { id: string; size: number }, selectedRevision?: RepoRevisionSelection) {
    const { id: remoteId, size } = item;
    if (auth.user?.role !== 'admin' || isImporting(repoId, kind, remoteId)) return false;
    const key = `${repoId}:${kind}:${remoteId}`;
    const generation = instanceGeneration;
    const session = authGeneration;
    pending.value.add(key);
    try {
      const update = await startRepoImport(repoId, kind, remoteId, selectedRevision?.size ?? size, selectedRevision);
      if (session !== authGeneration) return false;
      if (generation === instanceGeneration || update.instanceId === instanceId) onUpdate(update);
      else void refresh();
      return true;
    } catch (error) {
      if (session !== authGeneration) return false;
      // The POST response can be lost after the job has been accepted.
      void refresh();
      throw error;
    } finally {
      if (session === authGeneration) pending.value.delete(key);
    }
  }

  wsService.on('repo:import:updated', onUpdate);
  wsService.on('connection:ready', refresh);
  const stopConnection = wsService.onState(value => { connected.value = value; });
  watch(() => `${auth.user?.id ?? ''}:${auth.user?.role ?? ''}`, () => {
    snapshotRequest++;
    authGeneration++;
    instanceId = null;
    jobs.value = [];
    pending.value.clear();
    dismissed.value.clear();
    syncError.value = false;
    restarted.value = false;
  }, { flush: 'sync' });
  onScopeDispose(() => {
    snapshotRequest++;
    authGeneration++;
    wsService.off('repo:import:updated', onUpdate);
    wsService.off('connection:ready', refresh);
    stopConnection();
  });

  return { jobs, dismissed, connected, syncError, restarted, refresh, isImporting, start };
});
