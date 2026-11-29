<script setup lang="ts">
import type { FeaturedGame } from '#shared/catalog';

const props = defineProps<{ eventName: string; games: FeaturedGame[] }>();
const index = ref(0);
const currentGame = computed(() => props.games[index.value]);

watch(() => props.games, () => { index.value = 0; });

function move(direction: -1 | 1) {
  index.value = (index.value + direction + props.games.length) % props.games.length;
}
</script>

<template>
  <section
    v-if="currentGame"
    :aria-label="`Games at ${eventName}`"
    aria-roledescription="carousel"
    class="relative flex aspect-video items-end overflow-hidden rounded-box border border-base-300 bg-neutral p-5 text-white shadow-lg sm:p-7"
  >
    <img
      v-if="currentGame.heroUrl"
      :src="currentGame.heroUrl"
      alt=""
      class="absolute inset-0 h-full w-full object-cover"
      :fetchpriority="index === 0 ? 'high' : 'auto'"
    />
    <div v-if="currentGame.heroUrl" aria-hidden="true" class="absolute inset-0 bg-linear-to-t from-black/90 via-black/35 to-transparent" />
    <div class="relative flex w-full items-end justify-between gap-3">
      <div class="min-w-0 flex-1">
        <p class="mb-2 text-xs font-semibold tracking-widest uppercase wrap-anywhere">Games at {{ eventName }}</p>
        <img
          v-if="currentGame.logoUrl"
          :src="currentGame.logoUrl"
          :alt="currentGame.name"
          class="h-12 w-auto max-w-full object-contain object-left drop-shadow-md sm:h-16"
        />
        <p v-else class="text-2xl font-bold wrap-anywhere">{{ currentGame.name }}</p>
      </div>

      <div v-if="games.length > 1" class="flex shrink-0 items-center gap-1">
        <button type="button" class="btn btn-circle btn-sm border-white/40 bg-black/60 text-white hover:bg-black" aria-label="Previous game" @click="move(-1)">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m15 18-6-6 6-6" />
          </svg>
        </button>
        <span aria-hidden="true" class="rounded-full bg-black/60 px-2 py-1 text-xs tabular-nums">{{ index + 1 }} / {{ games.length }}</span>
        <button type="button" class="btn btn-circle btn-sm border-white/40 bg-black/60 text-white hover:bg-black" aria-label="Next game" @click="move(1)">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
        <span class="sr-only" aria-live="polite">{{ index + 1 }} of {{ games.length }}: {{ currentGame.name }}</span>
      </div>
    </div>
  </section>
</template>
