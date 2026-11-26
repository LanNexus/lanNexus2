<script setup lang="ts">
defineProps<{
  totalPages: number;
  currentPage: number;
}>();

const emit = defineEmits<{
  pageChange: [page: number];
}>();
</script>

<template>
  <div class="flex justify-center mt-6">
    <div class="join">
      <button
        type="button"
        v-for="p in totalPages"
        :key="p"
        class="join-item btn btn-sm"
        :class="{ 'btn-active': p === currentPage }"
        @click="emit('pageChange', p)"
      >
        {{ p }}
      </button>
    </div>
  </div>
</template>
