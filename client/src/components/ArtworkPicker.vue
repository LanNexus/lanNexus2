<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { isAxiosError } from 'axios';
import {
  downloadFinderArtwork, getFinderAssets, getFinderStatus, searchSteamGridDb,
  type FinderAssets, type FinderArtworkInput, type FinderArtworkImages, type FinderGame,
} from '../api/games';

const props = defineProps<{ name: string; steamGridDbId: string }>();
const emit = defineEmits<{
  apply: [images: FinderArtworkImages, steamGridDbId: string];
  close: [];
}>();

const search = ref(props.name);
const matches = ref<FinderGame[]>([]);
const gameId = ref(props.steamGridDbId);
const assets = ref<FinderAssets | null>(null);
const selected = ref<FinderArtworkInput['assets']>({});
const busy = ref(false);
const error = ref('');
const configured = ref(false);
const searched = ref(false);
const hasSelection = computed(() => Object.values(selected.value).some((id) => id !== undefined));
const categories = [
  { key: 'grid', assets: 'grids', label: 'Grids (Cards)' },
  { key: 'hero', assets: 'heroes', label: 'Heroes (Banners)' },
  { key: 'logo', assets: 'logos', label: 'Logos' },
  { key: 'icon', assets: 'icons', label: 'Icons' },
] as const;
const activeCategory = ref<(typeof categories)[number]['key']>('grid');

async function run(action: () => Promise<void>) {
  busy.value = true;
  error.value = '';
  try {
    await action();
  } catch (err) {
    error.value = isAxiosError<{ message?: string }>(err)
      ? err.response?.data?.message || 'Failed to load or download artwork. Please try again.'
      : 'Failed to load or download artwork. Please try again.';
  } finally {
    busy.value = false;
  }
}

async function loadAssets(id: string) {
  gameId.value = id;
  assets.value = null;
  selected.value = {};
  assets.value = await getFinderAssets(id);
}

async function searchGames() {
  await run(async () => {
    assets.value = null;
    selected.value = {};
    matches.value = [];
    searched.value = false;
    matches.value = await searchSteamGridDb(search.value.trim());
    searched.value = true;
  });
}

function toggle(key: keyof FinderArtworkInput['assets'], id: number) {
  selected.value[key] = selected.value[key] === id ? undefined : id;
}

async function apply() {
  await run(async () => {
    const images = await downloadFinderArtwork({ sgdbId: gameId.value, assets: selected.value });
    emit('apply', images, gameId.value);
  });
}

onMounted(() => run(async () => {
  configured.value = (await getFinderStatus()).steamgriddb;
  if (!configured.value) {
    error.value = 'SteamGridDB artwork is not configured on the server.';
    return;
  }
  if (gameId.value) {
    await loadAssets(gameId.value);
  } else if (search.value.trim()) {
    matches.value = await searchSteamGridDb(search.value.trim());
    searched.value = true;
  }
}));
</script>

<template>
  <div class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="artwork-title"
    @keydown.esc.stop.prevent="!busy && emit('close')">
    <div class="modal-box max-w-5xl">
      <div class="flex items-center justify-between gap-4">
        <h2 id="artwork-title" class="text-xl font-bold">Pick Artwork</h2>
        <button type="button" class="btn btn-sm btn-ghost" :disabled="busy" @click="emit('close')">Cancel</button>
      </div>
      <p class="text-sm opacity-60 my-3">Choose replacement images. Unselected images stay unchanged. Save the game to keep your changes.</p>
      <div v-if="error" role="alert" class="alert alert-error text-sm mb-3">{{ error }}</div>
      <div v-if="configured" class="flex gap-2 mb-4">
        <input v-model="search" aria-label="Search SteamGridDB" class="input input-bordered flex-1 min-w-0"
          :disabled="busy" maxlength="255" @keydown.enter.stop.prevent="!busy && search.trim() && searchGames()" />
        <button type="button" class="btn btn-outline" :disabled="busy || !search.trim()" @click="searchGames">Search</button>
      </div>
      <div v-if="busy" class="flex justify-center py-6" role="status" aria-label="Loading artwork">
        <span class="loading loading-spinner loading-lg"></span>
      </div>
      <template v-else>
        <div v-if="matches.length" class="flex flex-wrap gap-2 mb-4">
          <button v-for="match in matches" :key="match.externalId" type="button" class="btn btn-sm"
            :class="gameId === match.externalId && assets ? 'btn-primary' : 'btn-outline'"
            @click="run(() => loadAssets(match.externalId))">{{ match.name }}</button>
        </div>
        <p v-else-if="searched" class="text-sm opacity-60">No matching games found. Try another name.</p>
        <template v-if="assets">
          <div role="tablist" aria-label="Artwork type" class="tabs tabs-boxed mb-4">
            <button v-for="category in categories" :id="`artwork-tab-${category.key}`" :key="category.key"
              type="button" role="tab" class="tab" :class="{ 'tab-active': activeCategory === category.key }"
              :aria-selected="activeCategory === category.key" :aria-controls="`artwork-panel-${category.key}`"
              @click="activeCategory = category.key">
              {{ category.label }} ({{ assets[category.assets].length }})
              <span v-if="selected[category.key] !== undefined" class="ml-1 text-xs">Selected</span>
            </button>
          </div>
          <section v-for="category in categories" v-show="activeCategory === category.key" :key="category.key"
            :id="`artwork-panel-${category.key}`" role="tabpanel" :aria-labelledby="`artwork-tab-${category.key}`"
            class="mb-5">
            <h3 class="font-semibold mb-2">{{ category.label }}</h3>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
              <button v-for="asset in assets[category.assets]" :key="asset.id" type="button"
                class="rounded-lg border-2 p-2 bg-base-200"
                :class="selected[category.key] === asset.id ? 'border-primary' : 'border-transparent'"
                :aria-pressed="selected[category.key] === asset.id"
                :aria-label="`${category.label} ${asset.id}`" @click="toggle(category.key, asset.id)">
                <img :src="asset.thumb" :alt="`${category.label} ${asset.id}`" loading="lazy"
                  class="w-full h-24 object-contain" />
              </button>
            </div>
            <p v-if="!assets[category.assets].length" class="text-sm opacity-60">No artwork available.</p>
          </section>
        </template>
      </template>
      <div class="modal-action">
        <button type="button" class="btn btn-primary" :disabled="busy || !hasSelection" @click="apply">Use Selected Artwork</button>
      </div>
    </div>
  </div>
</template>
