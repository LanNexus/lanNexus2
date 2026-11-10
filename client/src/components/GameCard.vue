<script setup lang="ts">
import type { Game } from '../api/games';

defineProps<{
  game: Game;
}>();
</script>

<template>
  <div class="relative">
    <span
      v-if="game.sourceRepoId != null"
      class="badge badge-sm badge-info absolute top-2 left-2 z-10 shadow"
    >
      Imported
    </span>
    <router-link :to="`/games/${game.id}`" class="block">
      <div class="card h-[200px] overflow-hidden bg-base-100 shadow-md hover:shadow-xl hover:-translate-y-0.5 transition-all duration-200 flex flex-col rounded-3xl">
        <figure v-if="game.imageCard || game.headerImage" class="w-full h-full bg-base-300 rounded-t-3xl overflow-hidden">
          <img :src="game.imageCard || game.headerImage!" :alt="game.name" class="w-full h-full object-contain" />
        </figure>
        <div v-else class="card-body min-h-0 items-center justify-center text-center">
          <h2 class="card-title line-clamp-3 break-words" :title="game.name">{{ game.name }}</h2>
        </div>
      </div>
    </router-link>
  </div>
</template>
