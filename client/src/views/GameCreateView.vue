<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import GameForm from '../components/GameForm.vue';

const router = useRouter();
const store = useGamesStore();

const submitting = ref(false);
const error = ref('');

async function handleSubmit(payload: Record<string, unknown>) {
  error.value = '';
  submitting.value = true;
  try {
    const game = await store.createGame(payload);
    router.push(`/games/${game.id}`);
  } catch (err: any) {
    error.value = err?.response?.data?.message || 'Failed to create game';
  } finally {
    submitting.value = false;
  }
}

function handleCancel() {
  router.push('/games');
}
</script>

<template>
  <div>
    <h1 class="text-2xl font-bold mb-6">Create Game</h1>

    <GameForm
      :submitting="submitting"
      :error="error"
      @submit="handleSubmit"
      @cancel="handleCancel"
    />
  </div>
</template>
