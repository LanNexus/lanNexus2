<script setup lang="ts">
defineProps<{ startDate?: string; endDate?: string }>();
</script>

<template>
  <p v-if="startDate || endDate">
    <NuxtTime
      v-if="startDate" :datetime="startDate"
      locale="en" time-zone="UTC" date-style="medium" time-style="short" hour-cycle="h23"
    />
    <span v-if="endDate">
      {{ startDate ? ' – ' : 'Ends ' }}
      <NuxtTime :datetime="endDate" locale="en" time-zone="UTC" date-style="medium" time-style="short" hour-cycle="h23" />
    </span>
    UTC
  </p>
</template>
