<script setup lang="ts" generic="T">
defineProps<{
  items: T[];
}>();
</script>

<template>
  <div class="overflow-x-auto">
    <table class="table bg-base-100 rounded-xl shadow">
      <slot :items="items" />
    </table>
  </div>
</template>
