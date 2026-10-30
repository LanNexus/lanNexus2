<script setup lang="ts">
import { onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import { storeToRefs } from 'pinia';
import GameBadges from '../components/GameBadges.vue';
import LoadingSpinner from '../components/LoadingSpinner.vue';

const route = useRoute();
const router = useRouter();
const store = useGamesStore();
const { current: game, loading } = storeToRefs(store);

const id = route.params.id as string;

async function handleDelete() {
  if (!confirm('Delete this game?')) return;
  await store.deleteGame(id);
  router.push('/games');
}

onMounted(() => store.fetchGame(id));
</script>

<template>
  <LoadingSpinner v-if="loading" />

  <div v-else-if="game">
    <div v-if="game.heroImage || game.headerImage" class="mb-6">
      <img :src="game.heroImage || game.headerImage!" :alt="game.name" class="w-full h-64 object-cover rounded-xl" />
    </div>

    <div class="flex items-start justify-between mb-4">
      <div>
        <h1 class="text-3xl font-bold">{{ game.name }}</h1>
        <GameBadges :game="game" />
      </div>
      <div class="flex gap-2">
        <router-link :to="`/games/${game.id}/edit`" class="btn btn-sm">Edit</router-link>
        <button class="btn btn-sm btn-error" @click="handleDelete">Delete</button>
      </div>
    </div>

    <p class="opacity-80 whitespace-pre-line mb-6">{{ game.description }}</p>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      <div class="stats shadow">
        <div class="stat">
          <div class="stat-title">Executable</div>
          <div class="stat-value text-lg">{{ game.executable || '—' }}</div>
        </div>
      </div>
      <div class="stats shadow">
        <div class="stat">
          <div class="stat-title">Executables</div>
          <div class="stat-value text-sm">{{ game.executables?.join(', ') || '—' }}</div>
        </div>
      </div>
    </div>
  </div>

  <div v-else class="text-center py-12 opacity-60">
    Game not found.
  </div>
</template>
