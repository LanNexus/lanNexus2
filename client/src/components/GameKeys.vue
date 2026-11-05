<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useGamesStore } from '../stores/games';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';

const props = defineProps<{
  gameId: string;
}>();

const gamesStore = useGamesStore();
const authStore = useAuthStore();
const { adminKeys, myClaimedKey, availableKeyCount, keysLoading, usersList } = storeToRefs(gamesStore);
const { user } = storeToRefs(authStore);

const isAdmin = computed(() => user.value?.role === 'admin');
const isAuthenticated = computed(() => !!user.value);

const newKey = ref('');
const adding = ref(false);
const claiming = ref(false);
const error = ref('');
const loadingKeyId = ref<number | null>(null);
const keySelections = ref<Record<number, string>>({});

// Initialize selections when adminKeys changes
watch(
  () => adminKeys.value.map(k => ({ id: k.id, claimedBy: k.claimedBy })),
  (keys) => {
    for (const k of keys) {
      if (!(k.id in keySelections.value)) {
        keySelections.value[k.id] = k.claimedBy ? String(k.claimedBy) : '';
      }
    }
  },
  { immediate: true },
);

// Trigger assign/unassign when a selection changes
watch(
  () => ({ ...keySelections.value }),
  (selections, oldSelections) => {
    for (const [keyIdStr, userId] of Object.entries(selections)) {
      const keyId = Number(keyIdStr);
      const oldUserId = oldSelections?.[keyId];
      if (userId !== oldUserId && oldUserId !== undefined) {
        handleUserChange(keyId, userId ? Number(userId) : null);
      }
    }
  },
);

async function handleAdd() {
  const key = newKey.value.trim();
  if (!key) return;
  error.value = '';
  adding.value = true;
  try {
    await gamesStore.addKeyToGame(props.gameId, key);
    newKey.value = '';
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to add key';
  } finally {
    adding.value = false;
  }
}

async function handleClaim() {
  error.value = '';
  claiming.value = true;
  try {
    await gamesStore.claimGameKey(props.gameId);
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to claim key';
  } finally {
    claiming.value = false;
  }
}

async function handleDelete(keyId: number) {
  if (!confirm('Delete this key?')) return;
  error.value = '';
  try {
    await gamesStore.deleteKeyFromGame(props.gameId, keyId);
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to delete key';
  }
}

async function handleUserChange(keyId: number, userId: number | null) {
  error.value = '';
  loadingKeyId.value = keyId;
  try {
    if (userId === null) {
      await gamesStore.unassignKeyFromUser(props.gameId, keyId);
    } else {
      await gamesStore.assignKeyToUser(props.gameId, keyId, userId);
    }
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to update key';
  } finally {
    loadingKeyId.value = null;
  }
}

onMounted(() => {
  gamesStore.fetchKeys(props.gameId, isAdmin.value);
  if (isAdmin.value) gamesStore.fetchUsers();
});
</script>

<template>
  <div class="bg-base-100 rounded-xl p-6 shadow">
    <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-4">Keys</h3>

    <div v-if="error" class="alert alert-error text-sm py-2 mb-4">{{ error }}</div>

    <!-- Admin view -->
    <div v-if="isAdmin">
      <!-- Add key form -->
      <div class="flex gap-2 mb-4">
        <input
          v-model="newKey"
          type="text"
          placeholder="Enter a key..."
          class="input input-bordered input-sm flex-1 font-mono"
          @keyup.enter="handleAdd"
        />
        <button class="btn btn-sm btn-primary" :disabled="adding || !newKey.trim()" @click="handleAdd">
          <span v-if="adding" class="loading loading-spinner loading-sm"></span>
          Add
        </button>
      </div>

      <!-- Keys list -->
      <div v-if="keysLoading" class="flex justify-center py-4">
        <span class="loading loading-spinner loading-sm"></span>
      </div>

      <div v-else-if="adminKeys.length === 0" class="text-sm opacity-60">
        No keys added yet.
      </div>

      <div v-else class="space-y-2">
        <div
          v-for="key in adminKeys"
          :key="key.id"
          class="flex items-center justify-between p-2 rounded-lg gap-2 bg-base-200"
        >
          <div class="flex items-center gap-3 flex-1 min-w-0">
            <code class="font-mono text-sm truncate">{{ key.key }}</code>
          </div>

          <select
            v-model="keySelections[key.id]"
            class="select select-bordered select-sm w-48"
            :disabled="loadingKeyId === key.id"
          >
            <option value="">-- Available --</option>
            <option
              v-for="u in usersList"
              :key="u.id"
              :value="String(u.id)"
            >
              {{ u.displayName || u.email }}
            </option>
          </select>

          <button class="btn btn-xs btn-error btn-ghost" @click="handleDelete(key.id)">
            Delete
          </button>
        </div>
      </div>
    </div>

    <!-- Authenticated user view -->
    <div v-else-if="isAuthenticated">
      <!-- Already claimed -->
      <div v-if="myClaimedKey" class="bg-success/10 p-4 rounded-lg">
        <p class="text-sm font-semibold mb-1">Your key:</p>
        <code class="font-mono text-lg font-bold">{{ myClaimedKey.key }}</code>
      </div>

      <!-- Can claim -->
      <div v-else-if="availableKeyCount > 0">
        <p class="text-sm opacity-70 mb-3">
          {{ availableKeyCount }} key{{ availableKeyCount > 1 ? 's' : '' }} available
        </p>
        <button class="btn btn-sm btn-primary" :disabled="claiming" @click="handleClaim">
          <span v-if="claiming" class="loading loading-spinner loading-sm"></span>
          Claim a Key
        </button>
      </div>

      <!-- None available -->
      <div v-else class="text-sm opacity-60">
        No keys available.
      </div>
    </div>

    <!-- Not authenticated -->
    <div v-else class="text-sm opacity-60">
      Log in to claim a key.
    </div>
  </div>
</template>
