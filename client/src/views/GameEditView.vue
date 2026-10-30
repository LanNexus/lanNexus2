<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import { storeToRefs } from 'pinia';
import GameForm from '../components/GameForm.vue';
import LoadingSpinner from '../components/LoadingSpinner.vue';

const route = useRoute();
const router = useRouter();
const store = useGamesStore();
const { current: game, loading } = storeToRefs(store);

const id = route.params.id as string;
const submitting = ref(false);
const error = ref('');

async function handleSubmit(payload: Record<string, unknown>) {
  error.value = '';
  submitting.value = true;
  try {
    await store.updateGame(id, payload);
    router.push(`/games/${id}`);
  } catch (err: any) {
    error.value = err?.response?.data?.message || 'Failed to update game';
  } finally {
    submitting.value = false;
  }
}

function handleCancel() {
  router.push(`/games/${id}`);
}

onMounted(async () => {
  await store.fetchGame(id);
});
</script>

<template>
  <LoadingSpinner v-if="loading" />

  <div v-else-if="game">
    <h1 class="text-2xl font-bold mb-6">Edit Game: {{ game.name }}</h1>

    <GameForm
      :game="game"
      :submitting="submitting"
      :error="error"
      @submit="handleSubmit"
      @cancel="handleCancel"
    />
  </div>

  <div v-else class="text-center py-12 opacity-60">
    Game not found.
  </div>
</template>
