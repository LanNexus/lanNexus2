<script setup lang="ts">
import { onMounted, computed } from 'vue';
import { useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import GameCard from '../components/GameCard.vue';
import LoadingSpinner from '../components/LoadingSpinner.vue';
import Pagination from '../components/Pagination.vue';

const router = useRouter();
const store = useGamesStore();
const auth = useAuthStore();
const { games, meta, loading, searchTerm } = storeToRefs(store);

const isAdmin = computed(() => auth.user?.role === 'admin');

function onSearch() {
  store.fetchGames({ page: 1 });
}

function onPageChange(page: number) {
  store.fetchGames({ page });
}

function goToCreate() {
  router.push('/games/new');
}

onMounted(() => store.fetchGames());
</script>

<template>
  <div>
    <div class="flex items-center gap-4 mb-6">
      <h1 class="text-2xl font-bold">Games</h1>
      <input
        id="search"
        name="search"
        v-model="searchTerm"
        @keyup.enter="onSearch"
        type="text"
        placeholder="Search games..."
        class="input input-bordered w-full max-w-xs"
      />
      <button class="btn btn-sm" @click="onSearch">Search</button>
      <button v-if="isAdmin" class="btn btn-sm btn-primary" @click="goToCreate">
        + Create Game
      </button>
    </div>

    <LoadingSpinner v-if="loading" />

    <div v-else-if="!store.hasGames" class="text-center py-12 opacity-60">
      No games found.
    </div>

    <div v-else class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      <GameCard v-for="game in games" :key="game.id" :game="game" />
    </div>

    <Pagination
      v-if="store.totalPages > 1"
      :total-pages="store.totalPages"
      :current-page="meta.page"
      @page-change="onPageChange"
    />
  </div>
</template>
