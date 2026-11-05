<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import { storeToRefs } from 'pinia';
import PageLayout from '../components/PageLayout.vue';
import GameForm from '../components/GameForm.vue';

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
  <PageLayout :loading="loading">
    <template v-if="game" #title>Edit Game: {{ game.name }}</template>
    <template v-else #title>Edit Game</template>

    <template v-if="game" #actions>
      <router-link :to="`/games/${game.id}`" class="btn btn-ghost">Cancel</router-link>
    </template>

    <GameForm
      v-if="game"
      :game="game"
      :submitting="submitting"
      :error="error"
      @submit="handleSubmit"
      @cancel="handleCancel"
    />

    <div v-else class="text-center py-12 opacity-60">
      Game not found.
    </div>
  </PageLayout>
</template>
