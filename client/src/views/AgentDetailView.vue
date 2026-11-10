<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { useAgentsStore } from '../stores/agents';
import { useAuthStore } from '../stores/auth';
import PageLayout from '../components/PageLayout.vue';
import AgentLogs from '../components/AgentLogs.vue';

const route = useRoute();
const router = useRouter();
const store = useAgentsStore();
const auth = useAuthStore();
const { current: agent, loading } = storeToRefs(store);

const error = ref('');

let unsubscribeAgentEvents: (() => void) | null = null;

function formatDateTime(dateStr: string | null): string {
  if (!dateStr) return 'Never';
  return new Date(dateStr).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function handleDelete() {
  if (!agent.value) return;
  if (!confirm(`Delete agent "${agent.value.name}"? This cannot be undone.`)) return;
  error.value = '';
  try {
    await store.deleteAgent(agent.value.id);
    router.push('/agents');
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to delete agent';
  }
}

onMounted(async () => {
  if (auth.user?.role !== 'admin') {
    router.replace('/');
    return;
  }
  unsubscribeAgentEvents = store.subscribeToAgentEvents();
  await store.fetchAgent(Number(route.params.id));
});

// Route reuse: navigating from one agent to another does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId) return;
    error.value = '';
    await store.fetchAgent(Number(newId));
  },
);

onUnmounted(() => {
  unsubscribeAgentEvents?.();
  store.clearCurrent();
  store.clearLogs();
});
</script>

<template>
  <PageLayout :loading="loading">
    <template v-if="agent">
      <!-- Breadcrumb -->
      <div class="text-sm opacity-70 mb-4">
        <router-link to="/agents" class="link link-hover">Agents</router-link>
        <span class="mx-1">/</span>
        <span>{{ agent.name }}</span>
      </div>

      <!-- Info card -->
      <div class="bg-base-100 rounded-xl p-6 shadow mb-6">
        <div class="flex flex-wrap items-start justify-between gap-4 mb-4">
          <div class="min-w-0">
            <h1 class="text-3xl font-bold truncate">{{ agent.name }}</h1>
            <p class="text-sm opacity-60 mt-1">Registered machine and its reporting status</p>
          </div>
          <span
            class="badge"
            :class="agent.status === 'online' ? 'badge-success' : 'badge-ghost'"
          >
            {{ agent.status === 'online' ? 'Online' : 'Offline' }}
          </span>
        </div>

        <dl class="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2">
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">OS</dt>
            <dd class="font-medium text-sm">{{ agent.os }}</dd>
          </div>
          <div v-if="agent.hostname" class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Hostname</dt>
            <dd class="font-mono text-sm">{{ agent.hostname }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">IP Address</dt>
            <dd class="font-mono text-sm">{{ agent.ip }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Version</dt>
            <dd class="font-medium text-sm">{{ agent.version || 'unknown' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Last Seen</dt>
            <dd class="font-medium text-sm">{{ formatDateTime(agent.lastSeen) }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Created</dt>
            <dd class="font-medium text-sm">{{ formatDateTime(agent.createdAt) }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Updated</dt>
            <dd class="font-medium text-sm">{{ formatDateTime(agent.updatedAt) }}</dd>
          </div>
        </dl>
      </div>

      <!-- Admin actions -->
      <div class="flex gap-2">
        <router-link :to="`/agents/${agent.id}/edit`" class="btn btn-sm">Edit</router-link>
        <button class="btn btn-sm btn-outline btn-error" @click="handleDelete">Delete</button>
      </div>

      <div v-if="error" class="alert alert-error text-sm py-2 mt-4">{{ error }}</div>

      <!-- Logs -->
      <AgentLogs :agent-id="agent.id" />
    </template>

    <div v-else class="text-center py-12 opacity-60">
      Agent not found.
    </div>
  </PageLayout>
</template>
