<script setup lang="ts">
import { onMounted, computed } from 'vue';
import { useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import { HardDriveDownload } from 'lucide-vue-next';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import GameCard from '../components/GameCard.vue';

const router = useRouter();
const store = useGamesStore();
const auth = useAuthStore();
const { games, meta, loading, finderConfigured } = storeToRefs(store);

const isAdmin = computed(() => auth.user?.role === 'admin');

function onPageChange(page: number) {
  store.fetchGames({ page });
}

function goToCreate() {
  router.push('/games/new');
}

function goToImport() {
  router.push('/games/add');
}

onMounted(() => {
  store.fetchGames();
  store.checkFinderStatus();
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Games</template>

    <template #actions>
      <button v-if="isAdmin" class="btn btn-sm btn-primary" @click="goToImport">
        Add Game
      </button>
    </template>

    <!-- Empty state -->
    <div v-if="!loading && !store.hasGames" class="flex flex-col items-center justify-center py-16">
      <p class="text-sm opacity-50">No games found.</p>
    </div>

    <!-- Games grid -->
    <div v-if="store.hasGames" class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
      <GameCard v-for="game in games" :key="game.id" :game="game" />
      <!-- Import card (admin only) -->
      <div
        v-if="isAdmin"
        class="card bg-base-100 shadow-md hover:shadow-xl transition-all cursor-pointer border-2 border-dashed border-base-300 flex items-center justify-center min-h-[200px]"
        @click="goToImport"
      >
        <div class="text-center p-6">
          <div class="text-3xl mb-2 opacity-40">+</div>
          <p class="text-sm opacity-60">Add Game</p>
        </div>
      </div>
      <!-- Import from a remote repository (admin only) -->
      <router-link
        v-if="isAdmin"
        to="/repos"
        class="card bg-base-100 shadow-md hover:shadow-xl transition-all border-2 border-dashed border-base-300 flex items-center justify-center min-h-[200px]"
      >
        <div class="text-center p-6">
          <HardDriveDownload class="w-8 h-8 mx-auto mb-2 opacity-40" />
          <p class="text-sm opacity-60">Import from Repository</p>
        </div>
      </router-link>
    </div>

    <Pagination
      v-if="store.totalPages > 1"
      :total-pages="store.totalPages"
      :current-page="meta.page"
      @page-change="onPageChange"
    />
  </PageLayout>
</template>
