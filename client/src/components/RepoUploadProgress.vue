<script setup lang="ts">
import { computed } from 'vue';
import type { RepoUploadJob } from '../api/repos';
import { formatBytes, formatRemaining } from '../utils/format';

const props = defineProps<{ job: RepoUploadJob }>();
const preparing = computed(() => props.job.phase === 'preparing');
const transfer = computed(() => {
  const { preparation, progress } = props.job;
  if (preparing.value) return preparation && { ...preparation, bytes: preparation.writtenBytes };
  return progress && { ...progress, bytes: progress.sentBytes };
});
const percent = computed(() => transfer.value?.totalBytes
  ? Math.min(100, Math.floor(100 * transfer.value.bytes / transfer.value.totalBytes))
  : 0);
const status = computed(() => {
  if (props.job.status === 'succeeded') return 'Uploaded';
  if (props.job.status === 'failed') return props.job.error?.outcomeUnknown ? 'Upload outcome uncertain' : 'Upload failed';
  if (preparing.value) return transfer.value ? 'Building archive' : 'Checking files';
  if (props.job.phase === 'finalizing') return 'Waiting for repository confirmation';
  return 'Uploading archive';
});
</script>

<template>
  <p class="text-sm" :class="{ 'text-error': job.status === 'failed' }" role="status">{{ status }}</p>
  <template v-if="job.status === 'running'">
    <progress class="progress progress-primary w-full" :value.attr="percent" max="100" :aria-label="preparing ? 'Building archive' : 'Archive upload'"></progress>
    <p v-if="transfer" class="text-xs opacity-70">
      {{ formatBytes(transfer.bytes) }} / {{ formatBytes(transfer.totalBytes) }} ({{ percent }}%)
      <template v-if="job.phase !== 'finalizing' && transfer.estimatedSeconds">
        · About {{ formatRemaining(transfer.estimatedSeconds) }} left {{ preparing ? 'to build' : 'to upload' }}
      </template>
    </p>
    <p class="text-xs opacity-70">You can leave this page. The upload continues in the background.</p>
  </template>
  <p v-if="job.error" class="text-sm break-words">{{ job.error.message }}</p>
</template>
