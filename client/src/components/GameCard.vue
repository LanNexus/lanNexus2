<script setup lang="ts">
import type { Game } from '../api/games';
import GameBadges from './GameBadges.vue';

defineProps<{
  game: Game;
}>();
</script>

<template>
  <div class="card bg-base-100 shadow-md">
    <figure v-if="game.imageCard || game.headerImage">
      <img :src="game.imageCard || game.headerImage!" :alt="game.name" class="h-40 w-full object-cover" />
    </figure>
    <div class="card-body">
      <h2 class="card-title">{{ game.name }}</h2>
      <p class="text-sm opacity-70 line-clamp-2">{{ game.description }}</p>
      <GameBadges :game="game" />
      <div class="card-actions justify-end mt-2">
        <router-link :to="`/games/${game.id}`" class="btn btn-sm">View</router-link>
      </div>
    </div>
  </div>
</template>
