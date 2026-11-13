<script setup lang="ts">
import { computed } from 'vue';
import type { Game } from '../api/games';

const props = defineProps<{
  game: Game;
}>();

// Status is stored as 'Draft' or 'Published', but normalize case defensively so
// either casing reads as unpublished.
const isDraft = computed(() => props.game.status?.toLowerCase() === 'draft');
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
      <div
        class="card h-[200px] overflow-hidden bg-base-100 shadow-md transition-all duration-200 flex flex-col rounded-3xl"
        :class="isDraft ? 'opacity-60' : 'hover:shadow-xl hover:-translate-y-0.5'"
      >
        <figure
          v-if="game.imageCard || game.headerImage"
          class="w-full h-full bg-base-300 rounded-t-3xl overflow-hidden"
          :class="{ grayscale: isDraft }"
        >
          <img :src="game.imageCard || game.headerImage!" :alt="game.name" class="w-full h-full object-contain" />
        </figure>
        <div
          v-else
          class="card-body min-h-0 items-center justify-center text-center"
          :class="{ grayscale: isDraft }"
        >
          <h2 class="card-title line-clamp-3 break-words" :title="game.name">{{ game.name }}</h2>
        </div>
      </div>
      <span
        v-if="isDraft"
        class="badge badge-sm badge-warning absolute top-2 right-2 z-10 shadow"
      >
        Draft
      </span>
    </router-link>
  </div>
</template>
