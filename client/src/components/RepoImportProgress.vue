<script setup lang="ts">
import { computed, onMounted } from 'vue';
import type { RepoImportJob } from '../api/repos';
import { useRepoImportsStore } from '../stores/repo-imports';
import { formatBytes } from '../utils/format';

const props = defineProps<{ kind: RepoImportJob['kind']; repoId?: number }>();
const store = useRepoImportsStore();
const jobs = computed(() => store.jobs
  .filter(job => job.kind === props.kind && (props.repoId === undefined || job.repoId === props.repoId) &&
    !store.dismissed.has(job.id))
  .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running')));
const hasRunning = computed(() => jobs.value.some(job => job.status === 'running'));

onMounted(() => { void store.refresh(); });

function statusText(job: RepoImportJob) {
  if (job.status === 'succeeded') return 'Import complete';
  if (job.status === 'failed') return 'Import failed';
  if (job.phase === 'extracting') return 'Download complete. Extracting and saving files';
  if (job.phase === 'downloading') return 'Downloading archive';
  return 'Checking repository';
}

function percent(job: RepoImportJob) {
  if (job.phase === 'extracting') return 100;
  const download = job.download;
  if (!download) return 0;
  if (!download.totalBytes) return undefined;
  return Math.floor(100 * download.receivedBytes / download.totalBytes);
}

function remaining(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} hr`;
}
</script>

<template>
  <section v-if="jobs.length || store.syncError || store.restarted" aria-label="Repository imports" class="mb-4 space-y-2">
    <h2 v-if="jobs.length" class="font-semibold">Repository imports</h2>
    <div v-if="store.restarted" class="alert alert-warning text-sm py-2">
      Import history was reset after an API restart. Check the local library before retrying.
      <button class="btn btn-sm btn-ghost" @click="store.restarted = false">Dismiss</button>
    </div>
    <div v-if="store.syncError || (!store.connected && hasRunning)" class="alert alert-warning text-sm py-2">
      {{ store.syncError ? 'Import status could not be refreshed.' : 'Live import updates disconnected.' }}
      <button class="btn btn-sm btn-ghost" @click="store.refresh">Refresh status</button>
    </div>
    <div v-for="job in jobs" :key="job.id" class="rounded-lg border border-base-300 bg-base-100 p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="font-medium break-words">{{ job.name || `${job.kind === 'game' ? 'Game' : 'Server'} ${job.remoteId}` }}</p>
          <p class="text-sm" :class="{ 'text-error': job.status === 'failed' }" role="status">
            {{ statusText(job) }} <span v-if="props.repoId === undefined" class="opacity-70">· {{ job.repoName }}</span>
          </p>
        </div>
        <div v-if="job.status !== 'running'" class="flex gap-2">
          <router-link
            v-if="job.localId"
            :to="`/${job.kind === 'game' ? 'games' : 'servers'}/${job.localId}`"
            class="btn btn-sm btn-primary"
          >
            View {{ job.kind }}
          </router-link>
          <button class="btn btn-sm btn-ghost" @click="store.dismissed.add(job.id)">Dismiss</button>
        </div>
      </div>
      <template v-if="job.status === 'running'">
        <progress class="progress progress-primary w-full" :value.attr="percent(job)" max="100" aria-label="Archive download"></progress>
        <p v-if="job.download" class="text-xs opacity-70">
          {{ formatBytes(job.download.receivedBytes) }}
          <template v-if="job.download.totalBytes">
            / {{ formatBytes(job.download.totalBytes) }} ({{ percent(job) }}%)
          </template>
          <template v-else> downloaded · total size unavailable</template>
          <template v-if="job.download.estimatedSeconds">
            · About {{ remaining(job.download.estimatedSeconds) }} left to download
          </template>
        </p>
      </template>
      <p v-if="job.error" class="text-sm break-words">{{ job.error }}</p>
    </div>
  </section>
</template>
