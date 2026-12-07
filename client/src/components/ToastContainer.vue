<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { useToastsStore } from '../stores/toasts';

const toasts = useToastsStore();
const { items } = storeToRefs(toasts);
</script>

<template>
  <div class="toast" aria-live="assertive" aria-atomic="false">
    <div
      v-for="toast in items"
      :key="toast.id"
      role="alert"
      class="alert max-w-sm shadow-lg"
      :class="{
        'alert-error': toast.type === 'error',
        'alert-success': toast.type === 'success',
        'alert-info': toast.type === 'info',
        'alert-warning': toast.type === 'warning',
      }"
    >
      <span class="text-sm">{{ toast.message }}</span>
      <button
        type="button"
        class="btn btn-ghost btn-xs"
        aria-label="Dismiss notification"
        @click="toasts.dismiss(toast.id)"
      >
        Close
      </button>
    </div>
  </div>
</template>
