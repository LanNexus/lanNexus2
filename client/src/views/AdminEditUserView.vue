<script setup lang="ts">
import { ref, onMounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAdminStore } from '../stores/admin';
import type { AdminUser } from '../api/admin';
import { usePlaySessionsStore } from '../stores/play-sessions';
import { storeToRefs } from 'pinia';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import AvatarPicker from '../components/AvatarPicker.vue';

const route = useRoute();
const router = useRouter();
const store = useAdminStore();
const sessionsStore = usePlaySessionsStore();
const { allSessions } = storeToRefs(sessionsStore);

const id = Number(route.params.id);
const email = ref('');
const displayName = ref('');
const role = ref('');
const error = ref('');
const fieldErrors = ref<Record<string, string[]>>({});
const loading = ref(true);
const submitting = ref(false);
const targetUser = ref<AdminUser | null>(null);

const userSessions = computed(() =>
  allSessions.value.filter((s) => s.userId === id).slice(0, 10),
);

const userActiveSessions = computed(() =>
  userSessions.value.filter((s) => !s.endedAt),
);

function formatDuration(seconds: number | null): string {
  if (!seconds) return '—';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

function formatTime(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

onMounted(async () => {
  try {
    const user = await store.getUser(id);
    targetUser.value = user;
    email.value = user.email ?? '';
    displayName.value = user.displayName || '';
    role.value = user.role;
  } catch {
    error.value = 'User not found';
  } finally {
    loading.value = false;
  }
  await sessionsStore.fetchAllSessions({ perPage: 100 });
});

async function handleSubmit() {
  error.value = '';
  fieldErrors.value = {};
  submitting.value = true;
  try {
    await store.updateUser(id, {
      ...(!targetUser.value?.cloudLinked && email.value ? { email: email.value } : {}),
      ...(targetUser.value?.cloudLinked ? {} : { displayName: displayName.value || null }),
      role: role.value,
    });
    router.push('/users');
  } catch (err: any) {
    error.value = err?.response?.data?.message || 'Failed to update user';
    fieldErrors.value = err?.response?.data?.details || {};
  } finally {
    submitting.value = false;
  }
}

async function handleSaveAvatar(avatarOptions: Record<string, unknown>) {
  targetUser.value = await store.updateUser(id, { avatarOptions });
}
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Edit User</template>

    <div class="flex flex-col gap-6 max-w-4xl mx-auto">
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">User Details</h2>

          <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>

          <form v-if="!loading" @submit.prevent="handleSubmit" class="flex flex-col gap-3 mt-2">
            <FormField
              v-if="!targetUser?.cloudLinked"
              v-model="email"
              label="Email"
              id="email"
              name="email"
              type="email"
              autocomplete="off"
              required
              :error="fieldErrors.email?.[0]"
            />

            <FormField
              v-if="!targetUser?.cloudLinked"
              v-model="displayName"
              label="Display Name"
              id="displayName"
              name="displayName"
              type="text"
              autocomplete="off"
              :error="fieldErrors.displayName?.[0]"
            />
            <p v-else class="text-sm">Display name: {{ targetUser.displayName }} (managed through Cloud)</p>

            <FormField
              v-model="role"
              label="Role"
              id="role"
              name="role"
              variant="select"
              :options="[
                { value: 'user', label: 'User' },
                { value: 'moderator', label: 'Moderator' },
                { value: 'admin', label: 'Admin' },
              ]"
              :error="fieldErrors.role?.[0]"
            />

            <div class="card-actions justify-end mt-2">
              <button type="submit" class="btn btn-primary" :disabled="submitting">
                <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
                Save Changes
              </button>
            </div>
          </form>
        </div>
      </div>

      <AvatarPicker
        v-if="!targetUser?.cloudLinked"
        :self="false"
        :initial-options="targetUser?.avatarOptions ?? null"
        :seed-name="targetUser?.displayName || targetUser?.email || null"
        :save-handler="handleSaveAvatar"
      />

      <!-- Play History -->
      <div v-if="userSessions.length > 0" class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">
            Play History
            <span v-if="userActiveSessions.length > 0" class="badge badge-success badge-sm">
              {{ userActiveSessions.length }} active
            </span>
          </h2>
          <div class="overflow-x-auto mt-2">
            <table class="table table-sm">
              <thead>
                <tr>
                  <th>Game</th>
                  <th>Started</th>
                  <th>Duration</th>
                  <th class="w-16">Status</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="session in userSessions" :key="session.id">
                  <td class="text-sm font-medium">{{ session.gameName }}</td>
                  <td class="text-sm opacity-60">{{ formatTime(session.startedAt) }}</td>
                  <td class="text-sm">{{ formatDuration(session.duration) }}</td>
                  <td>
                    <span
                      class="badge badge-sm"
                      :class="session.endedAt ? 'badge-ghost' : 'badge-success'"
                    >
                      {{ session.endedAt ? 'Done' : 'Playing' }}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
