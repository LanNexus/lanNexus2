<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useAgentsStore } from '../stores/agents';
import { useAuthStore } from '../stores/auth';
import { useToastsStore } from '../stores/toasts';
import type { Agent, AgentStatus, CreateAgentPayload } from '../api/agents';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';

const router = useRouter();
const route = useRoute();
const store = useAgentsStore();
const auth = useAuthStore();
const toasts = useToastsStore();

const isEdit = computed(() => route.name === 'agent-edit');
const formError = ref('');
const loading = ref(false);
const saving = ref(false);

const OS_OPTIONS = [
  { value: 'Windows', label: 'Windows' },
  { value: 'macOS', label: 'macOS' },
  { value: 'Linux', label: 'Linux' },
  { value: '__other__', label: 'Other' },
];
const KNOWN_OS = OS_OPTIONS.filter((o) => o.value !== '__other__').map((o) => o.value);

const STATUS_OPTIONS: { value: AgentStatus; label: string }[] = [
  { value: 'offline', label: 'Offline' },
  { value: 'online', label: 'Online' },
];

const form = ref({
  name: '',
  os: 'Windows',
  customOs: '',
  ip: '',
  apiPort: '',
  status: 'offline',
  version: '',
});

const showCustomOs = computed(() => form.value.os === '__other__');

function applyAgent(agent: Agent) {
  // Agents report lowercase labels ("windows"); the form uses title case.
  const known = KNOWN_OS.find((os) => os.toLowerCase() === agent.os.toLowerCase());
  form.value = {
    name: agent.name,
    os: known ?? '__other__',
    customOs: known ? '' : agent.os,
    ip: agent.ip,
    apiPort: agent.apiPort != null ? String(agent.apiPort) : '',
    status: agent.status,
    version: agent.version ?? '',
  };
}

function parseAgentId(): number | null {
  const id = Number(route.params.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadAgentForEdit() {
  const id = parseAgentId();
  if (id === null) {
    formError.value = 'Invalid agent id.';
    return;
  }
  loading.value = true;
  const agent = await store.fetchAgent(id);
  if (agent) {
    applyAgent(agent);
  } else {
    formError.value = 'Agent not found.';
  }
  loading.value = false;
}

async function save() {
  formError.value = '';

  const name = form.value.name.trim();
  const os = showCustomOs.value ? form.value.customOs.trim() : form.value.os;
  const ip = form.value.ip.trim();

  if (!name) {
    formError.value = 'Name is required';
    return;
  }
  if (!os) {
    formError.value = 'Operating system is required';
    return;
  }
  if (!ip) {
    formError.value = 'IP address is required';
    return;
  }

  const payload: CreateAgentPayload = {
    name,
    os,
    ip,
    apiPort: form.value.apiPort ? Number(form.value.apiPort) : null,
    status: form.value.status as AgentStatus,
    version: form.value.version.trim() || null,
  };

  saving.value = true;
  try {
    if (isEdit.value) {
      const id = parseAgentId();
      if (id === null) {
        formError.value = 'Invalid agent id.';
        return;
      }
      await store.updateAgent(id, payload);
      router.push(`/agents/${id}`);
    } else {
      const agent = await store.createAgent(payload);
      router.push(`/agents/${agent.id}`);
    }
  } catch (e: any) {
    formError.value = e?.response?.data?.message || 'Failed to save agent. Please try again.';
  } finally {
    saving.value = false;
  }
}

watch(formError, (message) => {
  if (message) toasts.error(message);
});

onMounted(async () => {
  if (auth.user?.role !== 'admin') {
    router.replace('/');
    return;
  }
  if (!isEdit.value) return;
  await loadAgentForEdit();
});

// Route reuse: navigating between agent edit routes does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId) return;
    formError.value = '';
    if (!isEdit.value) return;
    await loadAgentForEdit();
  },
);
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>{{ isEdit ? 'Edit Agent' : 'New Agent' }}</template>

    <template #actions>
      <router-link
        :to="isEdit ? `/agents/${route.params.id}` : '/agents'"
        class="btn btn-sm btn-ghost"
      >
        Cancel
      </router-link>
    </template>

    <div class="card bg-base-100 shadow-md max-w-2xl">
      <div class="card-body space-y-4">
        <FormField
          v-model="form.name"
          label="Name"
          id="agent-name"
          name="name"
          placeholder="e.g. Front Desk PC"
          required
        />

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="flex flex-col gap-4">
            <FormField
              v-model="form.os"
              label="Operating System"
              id="agent-os"
              name="os"
              variant="select"
              :options="OS_OPTIONS"
              required
            />
            <FormField
              v-if="showCustomOs"
              v-model="form.customOs"
              label="Specify OS"
              id="agent-custom-os"
              name="customOs"
              placeholder="e.g. FreeBSD"
              required
            />
          </div>
          <div class="flex flex-col gap-4">
            <FormField
              v-model="form.ip"
              label="IP Address"
              id="agent-ip"
              name="ip"
              placeholder="192.168.1.10"
              required
            />
            <FormField
              v-model="form.apiPort"
              label="API Port"
              id="agent-api-port"
              name="apiPort"
              type="number"
              placeholder="3001"
            />
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            v-model="form.status"
            label="Status"
            id="agent-status"
            name="status"
            variant="select"
            :options="STATUS_OPTIONS"
          />
          <FormField
            v-model="form.version"
            label="Version"
            id="agent-version"
            name="version"
            placeholder="Optional"
          />
        </div>

        <div class="card-actions justify-end mt-4">
          <router-link
            :to="isEdit ? `/agents/${route.params.id}` : '/agents'"
            class="btn btn-ghost"
          >
            Cancel
          </router-link>
          <button class="btn btn-primary" :disabled="saving" @click="save">
            <span v-if="saving" class="loading loading-spinner loading-sm"></span>
            {{ isEdit ? 'Save Changes' : 'Create Agent' }}
          </button>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
