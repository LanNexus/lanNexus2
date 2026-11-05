<script setup lang="ts">
defineProps<{
  badge: string;
  badgeClass?: string;
  heroImage?: string | null;
  headerImage?: string | null;
  logo?: string | null;
  progress?: number;
}>();
</script>

<template>
  <div
    class="rounded-2xl shadow-lg min-h-[280px] flex flex-col overflow-hidden relative"
    :class="heroImage || headerImage ? '' : 'bg-base-100'"
  >
    <!-- Hero background -->
    <img
      v-if="heroImage || headerImage"
      :src="heroImage || headerImage!"
      alt=""
      class="absolute inset-0 w-full h-full object-cover"
    />
    <!-- Dark overlay -->
    <div
      v-if="heroImage || headerImage"
      class="absolute inset-0 bg-black/50"
    />

    <!-- Content -->
    <div
      class="relative z-10 p-6 flex flex-col h-full"
      :class="heroImage || headerImage ? 'text-white' : 'text-base-content'"
    >
      <div class="flex items-center gap-3 flex-shrink-0 justify-end">
        <span
          class="badge badge-lg text-lg px-4 py-2 font-bold tracking-wide"
          :class="badgeClass || 'badge-primary'"
        >
          {{ badge }}
        </span>
      </div>

      <div class="flex-1 flex items-center pl-2 min-w-0">
        <img
          v-if="logo"
          :src="logo"
          :alt="`${badge} logo`"
          class="max-h-32 max-w-xs object-contain drop-shadow-lg"
        />
        <slot v-else />
      </div>

      <div class="flex-shrink-0" :class="heroImage || headerImage ? 'text-white' : ''">
        <slot name="info" />
      </div>
    </div>

    <!-- Progress bar at the very bottom -->
    <div v-if="progress !== undefined" class="absolute bottom-0 left-0 right-0 h-2 z-20">
      <div
        class="h-full bg-primary transition-all duration-100"
        :style="{ width: `${progress}%` }"
      ></div>
    </div>
  </div>
</template>
