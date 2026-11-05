<script setup lang="ts">
import { ref, onMounted, computed } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { useAuthStore } from '../stores/auth';
import { useWebSocket } from '../composables/useWebSocket';
import PageLayout from '../components/PageLayout.vue';

// ── Static event reference (matches server src/ws/events.ts) ───────────

interface EventField {
  name: string;
  type: string;
  description: string;
}

interface EventDefinition {
  type: string;
  category: string;
  description: string;
  payloadFields: EventField[];
}

const eventDefinitions: EventDefinition[] = [
  {
    type: 'game:created',
    category: 'Game CRUD',
    description: 'A new game has been added to the library',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Game UUID' },
      { name: 'name', type: 'string', description: 'Game name' },
      { name: 'type', type: 'string', description: 'Game type (e.g. "Game", "DLC")' },
      { name: 'status', type: 'string', description: 'Publication status (Draft / Published)' },
      { name: 'description', type: 'string | null', description: 'Game description' },
      { name: 'needsKey', type: 'boolean', description: 'Whether a key is required to play' },
      { name: 'executable', type: 'string | null', description: 'Primary executable path' },
      { name: 'createdAt', type: 'Date | string', description: 'Timestamp of creation' },
      { name: 'updatedAt', type: 'Date | string', description: 'Timestamp of last update' },
    ],
  },
  {
    type: 'game:updated',
    category: 'Game CRUD',
    description: 'An existing game has been modified',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Game UUID' },
      { name: 'name', type: 'string', description: 'Updated game name' },
      { name: 'type', type: 'string', description: 'Updated game type' },
      { name: 'status', type: 'string', description: 'Updated status' },
      { name: 'description', type: 'string | null', description: 'Updated description' },
      { name: 'needsKey', type: 'boolean', description: 'Updated key requirement' },
      { name: 'executable', type: 'string | null', description: 'Updated executable path' },
      { name: 'updatedAt', type: 'Date | string', description: 'New timestamp' },
    ],
  },
  {
    type: 'game:deleted',
    category: 'Game CRUD',
    description: 'A game has been permanently removed',
    payloadFields: [
      { name: 'id', type: 'string', description: 'UUID of the deleted game' },
    ],
  },
  {
    type: 'key:added',
    category: 'Keys',
    description: 'An admin has added a new key to a game',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'key.id', type: 'number', description: 'Key record ID' },
      { name: 'key.key', type: 'string', description: 'The activation key string' },
      { name: 'key.claimedBy', type: 'number | null', description: 'User ID of claimer (null if unclaimed)' },
      { name: 'key.claimedByName', type: 'string | null', description: 'Display name of claimer' },
      { name: 'key.claimedAt', type: 'Date | string | null', description: 'When the key was claimed' },
      { name: 'key.createdAt', type: 'Date | string', description: 'When the key was added' },
    ],
  },
  {
    type: 'key:claimed',
    category: 'Keys',
    description: 'A user has claimed an available key',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'keyId', type: 'number', description: 'ID of the claimed key record' },
      { name: 'userId', type: 'number', description: 'ID of the user who claimed it' },
    ],
  },
  {
    type: 'key:assigned',
    category: 'Keys',
    description: 'An admin has assigned a key to a specific user',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'key.id', type: 'number', description: 'Key record ID' },
      { name: 'key.key', type: 'string', description: 'The activation key string' },
      { name: 'key.claimedBy', type: 'number | null', description: 'Assigned user ID' },
      { name: 'key.claimedByName', type: 'string | null', description: 'Assigned user display name' },
      { name: 'key.claimedAt', type: 'Date | string | null', description: 'Assignment timestamp' },
    ],
  },
  {
    type: 'key:unassigned',
    category: 'Keys',
    description: 'A key has been returned to the available pool',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'keyId', type: 'number', description: 'ID of the unassigned key record' },
    ],
  },
  {
    type: 'key:deleted',
    category: 'Keys',
    description: 'An admin has permanently deleted a key',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'keyId', type: 'number', description: 'ID of the deleted key record' },
    ],
  },
];

// ── Live event log ──────────────────────────────────────────────────────

interface LogEntry {
  id: number;
  timestamp: Date;
  type: string;
  payload: unknown;
}

const logEntries = ref<LogEntry[]>([]);
const logPaused = ref(false);
const filterText = ref('');
const filterCategory = ref('all');
const expandedPayloadId = ref<number | null>(null);

const auth = useAuthStore();
const { user: currentUser } = storeToRefs(auth);
const router = useRouter();
const { on } = useWebSocket();

const categories = computed(() => {
  const cats = new Set(eventDefinitions.map((e) => e.category));
  return ['all', ...Array.from(cats)];
});

const filteredDefinitions = computed(() => {
  if (filterCategory.value === 'all') return eventDefinitions;
  return eventDefinitions.filter((e) => e.category === filterCategory.value);
});

const filteredLog = computed(() => {
  if (!filterText.value) return logEntries.value;
  const search = filterText.value.toLowerCase();
  return logEntries.value.filter(
    (entry) =>
      entry.type.toLowerCase().includes(search) ||
      JSON.stringify(entry.payload).toLowerCase().includes(search),
  );
});

let logCounter = 0;

function handleEvent(type: string, payload: unknown) {
  if (logPaused.value) return;
  logEntries.value.unshift({
    id: ++logCounter,
    timestamp: new Date(),
    type,
    payload,
  });
  // Keep only the last 50 entries
  if (logEntries.value.length > 50) {
    logEntries.value.pop();
  }
}

function toggleExpand(id: number) {
  expandedPayloadId.value = expandedPayloadId.value === id ? null : id;
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString();
}

function clearLog() {
  logEntries.value = [];
}

onMounted(() => {
  // Redirect non-admins
  if (currentUser.value?.role !== 'admin') {
    router.replace('/');
    return;
  }

  // Subscribe to ALL events for the live log
  const eventTypes = [
    'game:created',
    'game:updated',
    'game:deleted',
    'key:added',
    'key:claimed',
    'key:assigned',
    'key:unassigned',
    'key:deleted',
  ];

  for (const eventType of eventTypes) {
    on(eventType, (payload: unknown) => handleEvent(eventType, payload as never));
  }
});
</script>

<template>
  <PageLayout>
    <template #title>WebSocket Events</template>
    <template #subtitle>Self-documenting event reference with real-time event log</template>

    <div class="flex flex-col gap-8">
      <!-- Event reference section -->
      <section>
        <div class="flex items-center justify-between pb-4 border-b border-base-300 mb-4">
          <h2 class="text-xl font-bold">Event Reference</h2>
          <div class="flex gap-2">
            <select
              v-model="filterCategory"
              class="select select-sm select-bordered"
            >
              <option v-for="cat in categories" :key="cat" :value="cat">
                {{ cat === 'all' ? 'All Categories' : cat }}
              </option>
            </select>
          </div>
        </div>

        <div class="flex flex-col gap-4">
          <div
            v-for="event in filteredDefinitions"
            :key="event.type"
            class="card bg-base-100 shadow-md"
          >
            <div class="card-body p-4">
              <div class="flex items-start justify-between gap-4">
                <div class="flex flex-col gap-1 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <code class="text-sm font-mono font-bold text-primary">{{ event.type }}</code>
                    <span class="badge badge-ghost text-xs">{{ event.category }}</span>
                  </div>
                  <p class="text-sm opacity-70 mt-1">{{ event.description }}</p>
                </div>
              </div>

              <!-- Payload fields -->
              <div class="mt-3">
                <div class="text-xs font-semibold opacity-50 uppercase tracking-wide mb-2">Payload Fields</div>
                <div class="overflow-x-auto">
                  <table class="table table-xs table-zebra w-full">
                    <thead>
                      <tr>
                        <th class="w-1/4">Field</th>
                        <th class="w-1/4">Type</th>
                        <th>Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="field in event.payloadFields" :key="field.name">
                        <td class="font-mono text-xs">{{ field.name }}</td>
                        <td>
                          <span class="badge badge-outline text-xs font-mono">{{ field.type }}</span>
                        </td>
                        <td class="text-sm">{{ field.description }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Live event log section -->
      <section>
        <div class="flex items-center justify-between pb-4 border-b border-base-300 mb-4">
          <div class="flex items-center gap-3">
            <h2 class="text-xl font-bold">Live Event Log</h2>
            <span class="badge badge-xs badge-ghost">{{ logEntries.length }} events</span>
          </div>
          <div class="flex items-center gap-2">
            <input
              v-model="filterText"
              type="text"
              placeholder="Filter events..."
              class="input input-sm input-bordered w-40"
            />
            <button
              class="btn btn-sm btn-ghost"
              :class="{ 'btn-active': logPaused }"
              @click="logPaused = !logPaused"
            >
              {{ logPaused ? 'Resume' : 'Pause' }}
            </button>
            <button class="btn btn-sm btn-outline btn-error" @click="clearLog">
              Clear
            </button>
          </div>
        </div>

        <!-- Log entries -->
        <div class="flex flex-col gap-2 max-h-[600px] overflow-y-auto">
          <div
            v-for="entry in filteredLog"
            :key="entry.id"
            class="bg-base-100 rounded-lg border border-base-300 p-3 hover:shadow-sm transition-shadow"
          >
            <div class="flex items-start gap-3">
              <!-- Timestamp -->
              <div class="text-xs opacity-50 font-mono whitespace-nowrap pt-0.5">
                {{ formatTime(entry.timestamp) }}
              </div>
              <!-- Event type badge -->
              <span
                class="badge badge-sm font-mono"
                :class="
                  entry.type.startsWith('game:')
                    ? 'badge-primary'
                    : 'badge-secondary'
                "
              >
                {{ entry.type }}
              </span>
              <!-- Payload preview -->
              <div class="flex-1 min-w-0">
                <p class="text-sm truncate opacity-70 font-mono">
                  {{ JSON.stringify(entry.payload).slice(0, 120) }}{{ JSON.stringify(entry.payload).length > 120 ? '...' : '' }}
                </p>
              </div>
              <!-- Expand button -->
              <button
                class="btn btn-xs btn-ghost"
                @click="toggleExpand(entry.id)"
              >
                {{ expandedPayloadId === entry.id ? 'Collapse' : 'Expand' }}
              </button>
            </div>

            <!-- Expanded payload -->
            <div
              v-if="expandedPayloadId === entry.id"
              class="mt-3 pt-3 border-t border-base-300"
            >
              <pre class="text-xs bg-base-200 p-3 rounded-lg overflow-x-auto whitespace-pre-wrap break-all">{{ JSON.stringify(entry.payload, null, 2) }}</pre>
            </div>
          </div>

          <!-- Empty state -->
          <div
            v-if="filteredLog.length === 0"
            class="flex flex-col items-center justify-center py-12 opacity-50"
          >
            <div class="text-4xl mb-3">📡</div>
            <p class="text-sm">
              {{ logPaused ? 'Log paused — resume to capture events' : 'No events captured yet. Create or modify a game to see events.' }}
            </p>
          </div>
        </div>
      </section>
    </div>
  </PageLayout>
</template>
