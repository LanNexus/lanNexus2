<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { RepoImportCompatibility } from '../api/repos';

defineProps<{ name: string; kind: 'game' | 'server'; compatibility: RepoImportCompatibility }>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog ref="dialog" class="modal" aria-labelledby="compatibility-title" aria-describedby="compatibility-description" @cancel.prevent="emit('cancel')">
    <div class="modal-box max-w-md">
      <h2 id="compatibility-title" class="font-bold text-lg">Version compatibility warning</h2>
      <p id="compatibility-description" class="mt-3">
        <template v-if="compatibility.status === 'too_old'">This {{ kind }} was exported from an older version and may not be compatible.</template>
        <template v-else-if="compatibility.status === 'newer'">This {{ kind }} was exported from a newer version and may not be compatible.</template>
        <template v-else>Compatibility for this {{ kind }} could not be determined.</template>
      </p>
      <p class="mt-3 font-medium break-words">{{ name }}</p>
      <dl class="mt-2 text-sm">
        <div><dt class="inline font-medium">Source version:</dt> <dd class="inline">{{ compatibility.sourceVersion ?? 'Unknown' }}</dd></div>
        <div><dt class="inline font-medium">Local version:</dt> <dd class="inline">{{ compatibility.localVersion }}</dd></div>
      </dl>
      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" autofocus @click="emit('cancel')">Cancel</button>
        <button class="btn btn-warning btn-sm" @click="emit('confirm')">Import anyway</button>
      </div>
    </div>
  </dialog>
</template>