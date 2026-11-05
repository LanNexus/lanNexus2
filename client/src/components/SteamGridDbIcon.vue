<script setup lang="ts">
defineProps<{
  size?: number;
}>();
</script>

<template>
  <svg
    :width="size ?? 16"
    :height="size ?? 16"
    viewBox="0 0 50 24"
    xmlns="http://www.w3.org/2000/svg"
    class="inline-block"
  >
    <rect x="0" y="0" width="50" height="24" rx="3" fill="#4787b4" />
    <rect x="3" y="3" width="44" height="18" rx="2" fill="#5fb4f0" />
    <text
      x="25"
      y="16"
      text-anchor="middle"
      font-size="10"
      font-weight="bold"
      font-family="system-ui, sans-serif"
      fill="#fff"
    >
      SGDB
    </text>
  </svg>
</template>
