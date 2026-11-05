<script setup lang="ts">
import LoadingSpinner from './LoadingSpinner.vue';

defineProps<{
  /** Page title displayed in the header */
  title?: string;
  /** Optional subtitle / description below the title */
  subtitle?: string;
  /** Whether to show a full-page loading spinner */
  loading?: boolean;
}>();
</script>

<template>
  <LoadingSpinner v-if="loading" />

  <div v-else class="flex flex-col gap-6">
    <!-- Page header: title + actions -->
    <div
      v-if="$slots.title || title || subtitle || $slots.subtitle || $slots.actions"
      class="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-base-300"
    >
      <div class="flex flex-col gap-1 min-w-0">
        <h1 v-if="title || $slots.title" class="text-2xl font-bold truncate">
          <slot name="title">{{ title }}</slot>
        </h1>
        <p v-if="subtitle || $slots.subtitle" class="text-sm opacity-70">
          <slot name="subtitle">{{ subtitle }}</slot>
        </p>
      </div>
      <div v-if="$slots.actions" class="flex gap-2 flex-shrink-0">
        <slot name="actions" />
      </div>
    </div>

    <!-- Page content -->
    <div class="flex-1">
      <slot />
    </div>
  </div>
</template>
