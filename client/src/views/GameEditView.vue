<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import type { Game } from '../api/games';
import PageLayout from '../components/PageLayout.vue';
import GameForm from '../components/GameForm.vue';

const route = useRoute();
const router = useRouter();
const store = useGamesStore();
const id = computed(() => String(route.params.id ?? ''));
const loadedGame = ref<Game | null>(null);
const game = computed(() => loadedGame.value?.id === id.value ? loadedGame.value : null);
const loading = ref(false);
const submitting = ref(false);
const error = ref('');
let generation = 0;

watch(id, async (targetId) => {
  const request = ++generation;
  loadedGame.value = null;
  error.value = '';
  submitting.value = false;
  loading.value = true;
  try {
    const result = await store.fetchGame(targetId);
    if (request === generation && result?.id === targetId) {
      if (result.sourceRepoId != null) {
        await router.replace(`/games/${targetId}`);
      } else {
        loadedGame.value = result;
      }
    }
  } catch (cause: unknown) {
    if (request === generation) error.value = (cause as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Failed to load game';
  } finally {
    if (request === generation) loading.value = false;
  }
}, { immediate: true, flush: 'sync' });

// A live deletion invalidates the verified form and its immediate attachments.
watch(() => store.current, (current) => {
  if (current === null && game.value) loadedGame.value = null;
}, { flush: 'sync' });

async function handleSubmit(payload: Record<string, unknown>) {
  if (!game.value || loading.value || submitting.value) return;
  const targetId = game.value.id;
  const request = generation;
  error.value = '';
  submitting.value = true;
  try {
    await store.updateGame(targetId, payload);
    if (request === generation && game.value?.id === targetId) router.push(`/games/${targetId}`);
  } catch (err: any) {
    if (request === generation) error.value = err?.response?.data?.message || 'Failed to update game';
  } finally {
    if (request === generation) submitting.value = false;
  }
}

function handleCancel() {
  router.push(`/games/${id.value}`);
}

onUnmounted(() => { generation++; });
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
      :key="game.id"
      :game="game"
      :submitting="submitting"
      :error="error"
      @submit="handleSubmit"
      @cancel="handleCancel"
    />

    <div v-else class="text-center py-12 opacity-60">
      {{ error || 'Game not found.' }}
    </div>
  </PageLayout>
</template>
