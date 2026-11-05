<script setup lang="ts">
defineProps<{
  heroImage?: string | null;
  headerImage?: string | null;
  logo?: string | null;
  icon?: string | null;
  title: string;
  timeRange: string;
}>();

function formatTime(dateStr: string): string {
  return new Date(dateStr).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}
</script>

<template>
  <div class="rounded-xl overflow-hidden relative h-full">
    <!-- Background hero image -->
    <img
      v-if="heroImage || headerImage"
      :src="heroImage || headerImage!"
      :alt="title"
      class="absolute inset-0 w-full h-full object-cover"
    />
    <div v-else class="absolute inset-0 bg-base-300" />

    <!-- Dark overlay -->
    <div class="absolute inset-0 bg-black/40" />

    <!-- Logo centered -->
    <div class="relative z-10 flex items-center justify-center h-full p-4">
      <img
        v-if="logo || icon"
        :src="logo || icon!"
        :alt="title"
        class="max-h-32 max-w-full object-contain drop-shadow-lg"
      />
      <span v-else class="text-2xl font-bold text-white/60 truncate">{{ title }}</span>
    </div>

    <!-- Time badge -->
    <div class="absolute top-3 right-3 z-10">
      <span class="badge badge-info badge-lg font-bold">{{ timeRange }}</span>
    </div>
  </div>
</template>
