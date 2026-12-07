<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import PageLayout from '../components/PageLayout.vue';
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
  <PageLayout>
    <template #title>Create Game</template>

    <template #actions>
      <button class="btn btn-ghost" @click="handleCancel">Cancel</button>
    </template>

    <GameForm
      wizard
      :submitting="submitting"
      :error="error"
      @submit="handleSubmit"
      @cancel="handleCancel"
    />
  </PageLayout>
</template>
