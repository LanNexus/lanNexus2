<script setup lang="ts">
import { ref, watch, reactive, computed } from 'vue';
import { useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import { storeToRefs } from 'pinia';
import PageLayout from '../components/PageLayout.vue';
import GameForm from '../components/GameForm.vue';
import MatchCard from '../components/MatchCard.vue';
import FormField from '../components/FormField.vue';
import GameDigTypePicker from '../components/GameDigTypePicker.vue';
import { CheckCircle } from 'lucide-vue-next';
import { listGameDigTypes } from '../api/games';
import type {
  FinderGame,
  FinderAsset,
  FinderGameDetails,
  SteamMatch,
  GameDigType,
} from '../api/games';

const router = useRouter();
const store = useGamesStore();
const { finderResults, finderAssets, finderLoading, finderError, sgdbMatches, steamMatches } = storeToRefs(store);

// Step: 1 = search, 2 = select assets, 3 = confirm & edit
const step = ref(1);
const searchQuery = ref('');
const selectedGame = ref<FinderGame | null>(null);
const selectedSgdbGame = ref<FinderGame | null>(null);
const finderDetails = ref<FinderGameDetails | null>(null);
const onSteam = ref(false);
const selectedAssets = ref<Record<string, FinderAsset | null>>({
  grids: null,
  heroes: null,
  logos: null,
  icons: null,
});
const importing = ref(false);
const importError = ref('');
const stepError = ref('');

// GameDig protocol types for the Match step's server-query card
const gameDigTypes = ref<GameDigType[]>([]);
const gameDigTypesLoading = ref(false);
const gameDigTypesError = ref('');

// Game-like object for GameForm in step 3
const confirmGame = reactive({
  id: '',
  rawgId: '',
  igdbId: '',
  steamGridDbId: '',
  steamAppId: '',
  gamedigType: '',
  queryPort: null as number | null,
  name: '',
  description: '',
  type: 'Other',
  status: 'Draft',
  icon: null as string | null,
  logo: null as string | null,
  headerImage: null as string | null,
  imageCard: null as string | null,
  heroImage: null as string | null,
  needsKey: false,
  executable: '',
  executables: [] as string[],
});

// FormField expects string | number, so proxy the nullable queryPort.
const queryPortInput = computed<string | number>({
  get: () => confirmGame.queryPort ?? '',
  set: (value) => {
    confirmGame.queryPort = value === '' ? null : Number(value);
  },
});

const selectedSteamMatch = ref<SteamMatch | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
watch(searchQuery, (val) => {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (!val.trim()) {
    store.clearFinderSearch();
    return;
  }
  debounceTimer = setTimeout(() => {
    store.searchGameFinder(val.trim());
  }, 300);
});

async function selectGame(game: FinderGame) {
  selectedGame.value = game;
  step.value = 2;
  stepError.value = '';
  // Reset the server-query selection so it does not carry over from a previous game.
  confirmGame.gamedigType = '';
  confirmGame.queryPort = null;

  try {
    // Match data and GameDig protocols are independent — load them together.
    await Promise.all([loadMatches(game), loadGameDigTypes()]);
  } catch (err: any) {
    stepError.value = err?.response?.data?.message || 'Failed to load game data';
  }
}

async function loadGameDigTypes() {
  // Already loaded (or in flight) — the list is static for the session.
  if (gameDigTypes.value.length > 0 || gameDigTypesLoading.value) return;
  gameDigTypesLoading.value = true;
  gameDigTypesError.value = '';
  try {
    gameDigTypes.value = await listGameDigTypes();
  } catch {
    gameDigTypesError.value = 'Failed to load GameDig protocols.';
  } finally {
    gameDigTypesLoading.value = false;
  }
}

async function loadMatches(game: FinderGame) {
  // Fetch provider details first (needed for name to search with).
  // If the canonical provider is down, fall back to the other provider's ID
  // so the finder still works when one upstream (RAWG or IGDB) is unavailable.
  let details: FinderGameDetails;
  try {
    details = await store.fetchFinderDetails(game.provider, game.externalId);
  } catch (err) {
    const fallbackProvider = game.provider === 'rawg' ? 'igdb' : 'rawg';
    const fallbackId = fallbackProvider === 'igdb' ? game.igdbId : game.rawgId;
    if (!fallbackId) throw err;
    details = await store.fetchFinderDetails(fallbackProvider, fallbackId);
  }
  finderDetails.value = details;
  onSteam.value = details.onSteam;

  confirmGame.name = details.name;
  confirmGame.description = details.description ?? '';
  confirmGame.rawgId = details.rawgId ?? game.rawgId ?? '';
  confirmGame.igdbId = details.igdbId ?? game.igdbId ?? '';
  confirmGame.steamAppId = details.steamAppId ?? '';

  // Search SteamGridDB always
  selectedSgdbGame.value = null;
  await store.searchSgdb(details.name);

  // Auto-select SGDB match (assets fetched in goToArtwork)
  if (sgdbMatches.value.length > 0) {
    selectedSgdbGame.value = sgdbMatches.value[0];
  }

  // Search Steam only if RAWG says the game is on Steam
  selectedSteamMatch.value = null;
  if (details.onSteam) {
    await store.searchSteam(details.name);
    if (steamMatches.value.length > 0) {
      selectedSteamMatch.value = steamMatches.value[0];
      confirmGame.steamAppId = steamMatches.value[0].id;
    }
  }
}

function selectSgdbGame(game: FinderGame) {
  selectedSgdbGame.value = game;
  // Clear selections and assets so they reload in step 3
  store.clearAssets();
  selectedAssets.value = { grids: null, heroes: null, logos: null, icons: null };
}

function selectSteamMatch(match: SteamMatch) {
  selectedSteamMatch.value = match;
  confirmGame.steamAppId = match.id;
}

async function onSteamToggle() {
  if (onSteam.value) {
    // User toggled on — search Steam
    await store.searchSteam(finderDetails.value?.name ?? '');
    if (steamMatches.value.length > 0) {
      selectedSteamMatch.value = steamMatches.value[0];
      confirmGame.steamAppId = steamMatches.value[0].id;
    }
  } else {
    // User toggled off — clear Steam match
    selectedSteamMatch.value = null;
    confirmGame.steamAppId = '';
  }
}

function toggleAsset(type: string, asset: FinderAsset) {
  const key = type as keyof typeof selectedAssets.value;
  if (selectedAssets.value[key]?.id === asset.id) {
    selectedAssets.value[key] = null;
  } else {
    selectedAssets.value[key] = asset;
  }
}

async function goToArtwork() {
  step.value = 3;
  // Fetch assets for the matched SGDB game
  if (selectedSgdbGame.value) {
    await store.fetchFinderAssets(selectedSgdbGame.value.externalId);
    if (finderAssets.value) {
      selectedAssets.value = {
        grids: finderAssets.value.grids[0] ?? null,
        heroes: finderAssets.value.heroes[0] ?? null,
        logos: finderAssets.value.logos[0] ?? null,
        icons: finderAssets.value.icons[0] ?? null,
      };
    }
  }
}

function goToConfirm() {
  if (!selectedGame.value) return;
  confirmGame.imageCard = selectedAssets.value.grids?.thumb ?? null;
  confirmGame.heroImage = selectedAssets.value.heroes?.thumb ?? null;
  confirmGame.logo = selectedAssets.value.logos?.thumb ?? null;
  confirmGame.icon = selectedAssets.value.icons?.thumb ?? null;
  confirmGame.steamGridDbId = selectedSgdbGame.value?.externalId ?? '';
  step.value = 4;
}

async function handleFormSubmit(payload: Record<string, unknown>) {
  if (!selectedGame.value) return;
  importing.value = true;
  importError.value = '';
  try {
    const game = await store.importFromFinder({
      rawgId: confirmGame.rawgId || undefined,
      igdbId: confirmGame.igdbId || undefined,
      sgdbId: selectedSgdbGame.value?.externalId || undefined,
      steamAppId: selectedSteamMatch.value?.id || confirmGame.steamAppId || undefined,
      assets: {
        grid: selectedAssets.value.grids?.id,
        hero: selectedAssets.value.heroes?.id,
        logo: selectedAssets.value.logos?.id,
        icon: selectedAssets.value.icons?.id,
      },
      overrides: payload,
    });
    router.push(`/games/${game.id}`);
  } catch (err: any) {
    const data = err?.response?.data;
    if (data?.details) {
      const detailMessages = Object.values(data.details).flat() as string[];
      importError.value = detailMessages.join(', ');
    } else {
      importError.value = data?.message || 'Failed to import game';
    }
  } finally {
    importing.value = false;
  }
}

function clearSearch() {
  searchQuery.value = '';
  store.clearFinderSearch();
  selectedGame.value = null;
  selectedSgdbGame.value = null;
  finderDetails.value = null;
  onSteam.value = false;
  confirmGame.gamedigType = '';
  confirmGame.queryPort = null;
  stepError.value = '';
  importError.value = '';
}

function handleCancel() {
  clearSearch();
  router.push('/games');
}

function goToCreate() {
  clearSearch();
  router.push('/games/new');
}

function goBack() {
  if (step.value === 1) {
    clearSearch();
    router.push('/games');
  } else if (step.value > 1) {
    step.value = step.value - 1;
    if (step.value === 1) {
      clearSearch();
    }
  }
}
</script>

<template>
  <PageLayout>
    <template #title>Add Game</template>

    <template #actions>
      <button class="btn btn-ghost btn-sm" @click="goBack">
        {{ step === 1 ? 'Back to Games' : 'Back' }}
      </button>
    </template>

    <!-- Step indicator -->
    <ul class="steps mb-6 w-full">
      <li class="step" :class="step >= 1 ? 'step-primary' : ''">Search</li>
      <li class="step" :class="step >= 2 ? 'step-primary' : ''">Match</li>
      <li class="step" :class="step >= 3 ? 'step-primary' : ''">Artwork</li>
      <li class="step" :class="step >= 4 ? 'step-primary' : ''">Confirm</li>
    </ul>

    <!-- Step 1: Search -->
    <div v-if="step === 1" class="flex flex-col gap-4">
      <div class="form-control">
        <input
          v-model="searchQuery"
          type="text"
          placeholder="Search for a game..."
          class="input input-bordered w-full"
          autofocus
        />
      </div>

      <div v-if="finderError" class="alert alert-warning text-sm py-2">{{ finderError }}</div>

      <div v-if="finderLoading" class="flex justify-center py-8">
        <span class="loading loading-spinner loading-md"></span>
      </div>

      <div v-else class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div
          v-for="game in finderResults"
          :key="`${game.provider}-${game.externalId}`"
          class="card bg-base-100 shadow-md cursor-pointer hover:shadow-lg transition-shadow"
          @click="selectGame(game)"
        >
          <div class="card-body p-5">
            <div class="flex items-start gap-5">
              <div class="w-20 h-20 rounded-lg bg-base-300 flex items-center justify-center overflow-hidden flex-shrink-0">
                <img
                  v-if="game.thumbnail"
                  :src="game.thumbnail"
                  :alt="game.name"
                  class="w-full h-full object-cover"
                />
                <span v-else class="loading loading-spinner loading-md opacity-40"></span>
              </div>
              <div class="min-w-0 flex-1">
                <h3 class="font-semibold text-base truncate">{{ game.name }}</h3>
                <p v-if="game.genres.length > 0" class="text-sm opacity-70 mt-1">
                  {{ game.genres.slice(0, 3).join(', ') }}
                </p>
                <p v-if="game.description" class="text-sm opacity-60 mt-1 line-clamp-2">
                  {{ game.description }}
                </p>
                <div class="flex gap-2 mt-2 items-center">
                  <span class="badge badge-ghost badge-xs">{{ game.provider.toUpperCase() }}</span>
                  <span v-if="game.rawgId && game.igdbId" class="badge badge-ghost badge-xs">merged</span>
                  <span v-if="game.releaseDate" class="badge badge-ghost badge-xs">
                    {{ game.releaseDate }}
                  </span>
                  <span v-if="game.rating" class="badge badge-primary badge-xs">
                    ★ {{ game.rating.toFixed(1) }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Custom game card (always last in the grid) -->
        <div
          class="card bg-base-100 shadow-md hover:shadow-xl transition-all cursor-pointer border-2 border-dashed border-base-300 flex items-center justify-center min-h-[120px]"
          @click="goToCreate"
        >
          <div class="text-center p-4">
            <div class="text-2xl mb-1 opacity-40">+</div>
            <p class="text-sm opacity-60">Create Game</p>
          </div>
        </div>

        <div v-if="searchQuery.trim() && finderResults.length === 0" class="flex flex-col items-center justify-center py-12 col-span-full">
          <p class="text-sm opacity-50">No results found for "{{ searchQuery }}"</p>
        </div>
      </div>
    </div>

    <!-- Step 2: Match -->
    <div v-if="step === 2 && selectedGame" class="flex flex-col gap-6">
      <div v-if="stepError" class="alert alert-error text-sm py-2">{{ stepError }}</div>
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">{{ selectedGame.name }}</h2>
          <p class="text-sm opacity-60">Confirm the SteamGridDB and Steam matches for this game.</p>
        </div>
      </div>

      <div v-if="finderLoading" class="flex justify-center py-8">
        <span class="loading loading-spinner loading-lg"></span>
      </div>

      <template v-else>
        <!-- SteamGridDB match -->
        <MatchCard
          v-if="sgdbMatches.length > 0"
          :matches="sgdbMatches.map(m => ({ id: m.externalId, name: m.name, image: m.thumbnail }))"
          :selected-id="selectedSgdbGame?.externalId ?? null"
          title="SteamGridDB Match"
          description="Select the game to use for artwork."
          @select="id => selectSgdbGame(sgdbMatches.find(m => m.externalId === id)!)"
        />

        <!-- Steam status -->
        <div class="card bg-base-100 shadow-md">
          <div class="card-body py-4">
            <div class="flex items-center justify-between">
              <div>
                <p class="text-sm font-medium">Available on Steam</p>
                <p class="text-sm opacity-60">
                  {{ onSteam ? 'Game will be linked to Steam' : 'Not on Steam — no Steam App ID will be stored' }}
                </p>
              </div>
              <input type="checkbox" class="toggle" v-model="onSteam" @change="onSteamToggle" />
            </div>
          </div>
        </div>

        <!-- Steam match -->
        <MatchCard
          v-if="onSteam && steamMatches.length > 0"
          :matches="steamMatches.map(m => ({ id: m.id, name: m.name, image: m.image, metascore: m.metascore, platforms: m.platforms }))"
          :selected-id="selectedSteamMatch?.id ?? null"
          title="Steam Match"
          description="Select the game to get its Steam App ID."
          @select="id => selectSteamMatch(steamMatches.find(m => m.id === id)!)"
        />

        <!-- Server query (GameDig) -->
        <div class="card bg-base-100 shadow-md">
          <div class="card-body">
            <h2 class="card-title">Server Query</h2>
            <p class="text-sm opacity-60">
              Optional — pick the GameDig protocol used to query this game's server status.
              The port is auto-filled from the protocol but can be overridden.
            </p>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
              <GameDigTypePicker
                v-model="confirmGame.gamedigType"
                v-model:port="confirmGame.queryPort"
                :types="gameDigTypes"
                :loading="gameDigTypesLoading"
                :error="gameDigTypesError"
                label="GameDig Protocol"
              />
              <FormField
                v-model="queryPortInput"
                label="Query Port"
                id="queryPort"
                name="queryPort"
                type="number"
                placeholder="Auto-filled from protocol"
              />
            </div>
          </div>
        </div>

        <div class="flex justify-end">
          <button class="btn btn-primary" @click="goToArtwork">
            Continue to Artwork
          </button>
        </div>
      </template>
    </div>

    <!-- Step 3: Select Artwork -->
    <div v-if="step === 3 && selectedGame" class="flex flex-col gap-6">
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">{{ selectedGame.name }}</h2>
          <p class="text-sm opacity-60">Select artwork to download. Click to toggle selection.</p>
        </div>
      </div>

      <div v-if="finderLoading" class="flex justify-center py-8">
        <span class="loading loading-spinner loading-lg"></span>
      </div>

      <div v-else-if="finderAssets" class="flex flex-col gap-6">
        <!-- Grids -->
        <div class="card bg-base-100 shadow-md" v-if="finderAssets.grids.length > 0">
          <div class="card-body">
            <h3 class="card-title text-base">Grids (Cards)</h3>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div
                v-for="asset in finderAssets.grids.slice(0, 8)"
                :key="asset.id"
                class="relative cursor-pointer rounded-lg overflow-hidden border-2 transition-all"
                :class="selectedAssets.grids?.id === asset.id ? 'border-primary' : 'border-transparent'"
                @click="toggleAsset('grids', asset)"
              >
                <img :src="asset.thumb" :alt="`Grid ${asset.id}`" class="w-full h-20 object-cover" />
                <div
                  v-if="selectedAssets.grids?.id === asset.id"
                  class="absolute top-1 right-1 badge badge-primary badge-xs"
                >
                  ✓
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Heroes -->
        <div class="card bg-base-100 shadow-md" v-if="finderAssets.heroes.length > 0">
          <div class="card-body">
            <h3 class="card-title text-base">Heroes (Banners)</h3>
            <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div
                v-for="asset in finderAssets.heroes.slice(0, 6)"
                :key="asset.id"
                class="relative cursor-pointer rounded-lg overflow-hidden border-2 transition-all"
                :class="selectedAssets.heroes?.id === asset.id ? 'border-primary' : 'border-transparent'"
                @click="toggleAsset('heroes', asset)"
              >
                <img :src="asset.thumb" :alt="`Hero ${asset.id}`" class="w-full h-24 object-cover" />
                <div
                  v-if="selectedAssets.heroes?.id === asset.id"
                  class="absolute top-1 right-1 badge badge-primary badge-xs"
                >
                  ✓
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Logos -->
        <div class="card bg-base-100 shadow-md" v-if="finderAssets.logos.length > 0">
          <div class="card-body">
            <h3 class="card-title text-base">Logos</h3>
            <div class="grid grid-cols-3 md:grid-cols-6 gap-3">
              <div
                v-for="asset in finderAssets.logos.slice(0, 12)"
                :key="asset.id"
                class="relative cursor-pointer rounded-lg overflow-hidden border-2 transition-all bg-base-300 p-2"
                :class="selectedAssets.logos?.id === asset.id ? 'border-primary' : 'border-transparent'"
                @click="toggleAsset('logos', asset)"
              >
                <img :src="asset.thumb" :alt="`Logo ${asset.id}`" class="w-full h-16 object-contain" />
                <div
                  v-if="selectedAssets.logos?.id === asset.id"
                  class="absolute top-1 right-1 badge badge-primary badge-xs"
                >
                  ✓
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Icons -->
        <div class="card bg-base-100 shadow-md" v-if="finderAssets.icons.length > 0">
          <div class="card-body">
            <h3 class="card-title text-base">Icons</h3>
            <div class="grid grid-cols-4 md:grid-cols-8 gap-3">
              <div
                v-for="asset in finderAssets.icons.slice(0, 16)"
                :key="asset.id"
                class="relative cursor-pointer rounded-lg overflow-hidden border-2 transition-all bg-base-300"
                :class="selectedAssets.icons?.id === asset.id ? 'border-primary' : 'border-transparent'"
                @click="toggleAsset('icons', asset)"
              >
                <img :src="asset.thumb" :alt="`Icon ${asset.id}`" class="w-full h-12 object-contain p-1" />
                <div
                  v-if="selectedAssets.icons?.id === asset.id"
                  class="absolute top-0.5 right-0.5 badge badge-primary badge-xs"
                >
                  ✓
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="flex justify-end">
          <button class="btn btn-primary" @click="goToConfirm">
            Continue to Confirm
          </button>
        </div>
      </div>

      <div v-else class="flex flex-col items-center justify-center py-12">
        <p class="text-sm opacity-50">No artwork found on SteamGridDB for this game.</p>
      </div>
    </div>

    <!-- Step 4: Confirm — uses the same GameForm as create/edit -->
    <div v-if="step === 4 && selectedGame">
      <div v-if="importError" class="alert alert-error text-sm py-2 mb-4">{{ importError }}</div>
      <GameForm
        :game="confirmGame"
        :submitting="importing"
        :submit-label="'Import Game'"
        @submit="handleFormSubmit"
        @cancel="handleCancel"
      />
    </div>
  </PageLayout>
</template>
