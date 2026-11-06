<script setup lang="ts">
import { ref, computed, nextTick } from 'vue';
import { ChevronDown, Search, X } from 'lucide-vue-next';
import type { GameDigType } from '../api/games';

const props = withDefaults(
  defineProps<{
    modelValue: string;
    port: number | null;
    types: GameDigType[];
    loading?: boolean;
    error?: string;
    label?: string;
  }>(),
  {
    loading: false,
    error: '',
    label: '',
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string];
  'update:port': [value: number | null];
}>();

const open = ref(false);
const query = ref('');
const searchInput = ref<HTMLInputElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);

const selected = computed<GameDigType | null>(
  () => props.types.find((t) => t.type === props.modelValue) ?? null,
);

// Fall back to the raw id when the selected type is not in the loaded list
// (e.g. the list has not loaded yet but a value was restored).
const displayLabel = computed(() => {
  if (selected.value) return selected.value.name;
  if (props.modelValue) return props.modelValue;
  return '';
});

const filtered = computed<GameDigType[]>(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return props.types;
  return props.types.filter(
    (t) => t.name.toLowerCase().includes(q) || t.type.toLowerCase().includes(q),
  );
});

function openPanel() {
  open.value = true;
  query.value = '';
  nextTick(() => searchInput.value?.focus());
}

function close() {
  open.value = false;
  query.value = '';
  // Return focus to the trigger so keyboard users keep their place.
  trigger.value?.focus();
}

function toggle() {
  if (open.value) close();
  else openPanel();
}

function select(item: GameDigType) {
  emit('update:modelValue', item.type);
  // Auto-fill the port with the protocol's default, if it has one.
  emit('update:port', item.port);
  close();
}

function clear() {
  emit('update:modelValue', '');
  emit('update:port', null);
  close();
}

function selectFirst() {
  if (filtered.value.length > 0) {
    select(filtered.value[0]!);
  }
}
</script>

<template>
  <div class="relative">
    <span v-if="label" class="label-text block mb-1.5">{{ label }}</span>

    <!-- Collapsed trigger + clear, styled as a segmented control -->
    <div class="flex w-full">
      <button
        ref="trigger"
        type="button"
        class="btn btn-ghost border border-base-300 flex-1 justify-between font-normal rounded-r-none"
        :class="{ 'opacity-60': loading }"
        aria-haspopup="listbox"
        :aria-expanded="open"
        :aria-label="label ? `${label}: ${displayLabel || 'Select GameDig type'}` : undefined"
        :disabled="loading"
        @click="toggle"
      >
        <span class="flex items-center gap-2 min-w-0 flex-1">
          <span v-if="loading" class="loading loading-spinner loading-xs"></span>
          <span v-else-if="displayLabel" class="truncate">{{ displayLabel }}</span>
          <span v-else class="opacity-50">Select GameDig type...</span>
          <span
            v-if="port !== null && displayLabel && !loading"
            class="badge badge-ghost badge-xs shrink-0"
          >
            {{ port }}
          </span>
        </span>
        <ChevronDown
          :size="16"
          class="opacity-60 shrink-0 transition-transform"
          :class="{ 'rotate-180': open }"
        />
      </button>
      <button
        v-if="modelValue && !loading"
        type="button"
        class="btn btn-ghost border border-base-300 border-l-0 rounded-l-none px-2"
        aria-label="Clear selection"
        title="Clear selection"
        @click="clear"
      >
        <X :size="16" />
      </button>
    </div>

    <p v-if="error" class="text-xs text-error mt-1.5">{{ error }}</p>

    <!-- Expanded dropdown -->
    <template v-if="open">
      <!-- Click-away backdrop -->
      <div class="fixed inset-0 z-40" @click="close"></div>

      <div
        class="absolute left-0 right-0 top-full z-50 mt-1 bg-base-100 border border-base-300 rounded-box shadow-lg"
      >
        <!-- Search -->
        <div class="p-2 border-b border-base-300">
          <div class="relative">
            <Search
              :size="14"
              class="absolute left-2.5 top-1/2 -translate-y-1/2 opacity-50 pointer-events-none"
            />
            <input
              ref="searchInput"
              v-model="query"
              type="text"
              placeholder="Search protocols..."
              aria-label="Search protocols"
              class="input input-sm input-bordered w-full pl-8"
              @keydown.escape="close"
              @keydown.enter.prevent="selectFirst"
            />
          </div>
        </div>

        <!-- Loading -->
        <div v-if="loading" class="flex justify-center py-6">
          <span class="loading loading-spinner loading-md"></span>
        </div>

        <!-- Empty -->
        <div v-else-if="filtered.length === 0" class="px-3 py-4">
          <p class="text-sm opacity-50 text-center">
            {{ types.length === 0 ? 'No protocols available' : 'No matching protocols' }}
          </p>
        </div>

        <!-- Options -->
        <ul
          v-else
          role="listbox"
          :aria-label="label || 'GameDig protocols'"
          class="max-h-64 overflow-y-auto p-1"
        >
          <li v-for="item in filtered" :key="item.type">
            <button
              type="button"
              role="option"
              :aria-selected="item.type === modelValue"
              class="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left transition-colors hover:bg-base-200"
              :class="{ 'bg-base-200': item.type === modelValue }"
              @click="select(item)"
            >
              <span class="flex-1 min-w-0">
                <span class="block font-medium text-sm truncate">{{ item.name }}</span>
                <span class="block font-mono text-xs opacity-50 truncate">{{ item.type }}</span>
              </span>
              <span v-if="item.port" class="badge badge-ghost badge-xs shrink-0">
                {{ item.port }}
              </span>
            </button>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>
