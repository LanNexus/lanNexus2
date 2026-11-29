<script setup lang="ts">
import { ref, watch } from 'vue';
import { useReposStore } from '../stores/repos';

const props = defineProps<{ repoId: number; hasRunning: boolean }>();
const emit = defineEmits<{ restart: [] }>();
const store = useReposStore();
const restarted = ref(false);
watch(() => store.uploadInstanceId, (instance, previous) => {
  restarted.value = !!instance && !!previous && instance !== previous;
  if (restarted.value) emit('restart');
});
</script>

<template>
  <div v-if="restarted" class="alert alert-warning text-sm py-2 mb-4" role="status">
    Upload history was reset after an API restart. Check this repository before retrying an upload.
    <button class="btn btn-sm btn-ghost" @click="restarted = false">Dismiss</button>
  </div>
  <div v-if="store.uploadSyncErrors[props.repoId] || (!store.uploadConnected && props.hasRunning)" class="alert alert-warning text-sm py-2 mb-4" role="status">
    <span>{{ store.uploadSyncErrors[props.repoId] || 'Live upload updates disconnected.' }}</span>
    <button class="btn btn-sm btn-ghost" @click="store.fetchUploadJobs(props.repoId)">Refresh status</button>
  </div>
</template>
