<script setup lang="ts">
import type { Game } from '../api/games';

defineProps<{
  game: Game;
}>();
</script>

<template>
  <div class="flex gap-2 mt-2">
    <span class="badge badge-primary">{{ game.type }}</span>
    <span class="badge" :class="game.status === 'Published' ? 'badge-success' : 'badge-ghost'">
      {{ game.status }}
    </span>
    <span v-if="game.needsKey" class="badge badge-warning">Key Required</span>
  </div>
</template>
