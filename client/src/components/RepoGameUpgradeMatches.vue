<script setup lang="ts">
import { onUnmounted, ref } from 'vue';
import { listGames } from '../api/games';
import type { Game } from '../api/games';
import GameRepositoryUpgrade from './GameRepositoryUpgrade.vue';

const props = defineProps<{ repoId: number; itemId: string }>();
const opened = ref(false);
const loading = ref(false);
const error = ref('');
const page = ref(1);
const totalPages = ref(0);
const matches = ref<Game[]>([]);
const selected = ref<Game | null>(null);
let sequence = 0;

async function load(targetPage: number) {
  if (loading.value || targetPage < 1) return;
  const request = ++sequence;
  loading.value = true;
  error.value = '';
  selected.value = null;
  try {
    const result = await listGames({ page: targetPage, perPage: 100 });
    if (request !== sequence) return;
    page.value = result.meta.page;
    totalPages.value = result.meta.totalPages;
    matches.value = result.items.filter(game => game.sourceRepoId === props.repoId && game.sourceGameId === props.itemId);
  } catch {
    if (request === sequence) { matches.value = []; error.value = 'Could not load local games.'; }
  } finally {
    if (request === sequence) loading.value = false;
  }
}

function open() {
  opened.value = true;
  void load(1);
}

onUnmounted(() => { sequence++; });
</script>

<template>
  <section class="border-t border-base-300 pt-4 mt-4" aria-label="Local game copies">
    <div class="flex items-center justify-between gap-2">
      <h4 class="font-semibold">Local game copies</h4>
      <button v-if="!opened" class="btn btn-outline btn-sm" @click="open">Find local copies</button>
    </div>
    <template v-if="opened">
      <p class="text-sm opacity-70 mt-2">Matching copies on local games page {{ page }} of {{ Math.max(totalPages, 1) }}.</p>
      <p v-if="loading" role="status" class="text-sm mt-2">Loading local games...</p>
      <p v-else-if="error" role="alert" class="text-sm mt-2">{{ error }} <button class="link" @click="load(page)">Retry</button></p>
      <p v-else-if="!matches.length" class="text-sm mt-2">No matching copies on this page.</p>
      <ul v-else class="mt-2 divide-y divide-base-300">
        <li v-for="game in matches" :key="game.id" class="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
          <router-link :to="`/games/${game.id}`" class="link">{{ game.name }} <span class="font-mono text-xs">{{ game.id }}</span></router-link>
          <button class="btn btn-ghost btn-sm" @click="selected = game">Check upgrade</button>
        </li>
      </ul>
      <div class="flex gap-2 mt-2">
        <button class="btn btn-ghost btn-xs" :disabled="loading || page <= 1" @click="load(page - 1)">Previous page</button>
        <button class="btn btn-ghost btn-xs" :disabled="loading || page >= totalPages" @click="load(page + 1)">Next page</button>
      </div>
      <GameRepositoryUpgrade v-if="selected" :key="selected.id" :game-id="selected.id" :game-name="selected.name" />
    </template>
  </section>
</template>