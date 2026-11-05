<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { getFinderIcon } from '../api/games';
import { Gamepad2 } from 'lucide-vue-next';

const props = defineProps<{
  gameId: number;
  name: string;
}>();

const icon = ref<string | null>(null);
const loaded = ref(false);

onMounted(async () => {
  try {
    icon.value = await getFinderIcon(String(props.gameId));
  } catch {
    // ignore
  } finally {
    loaded.value = true;
  }
});
</script>

<template>
  <div class="w-20 h-20 rounded-lg bg-base-300 flex items-center justify-center overflow-hidden flex-shrink-0">
    <img
      v-if="icon"
      :src="icon"
      :alt="name"
      class="w-full h-full object-contain p-1.5"
    />
    <span v-else-if="!loaded" class="loading loading-spinner loading-md opacity-40"></span>
    <Gamepad2 v-else class="w-6 h-6 opacity-20" />
  </div>
</template>
