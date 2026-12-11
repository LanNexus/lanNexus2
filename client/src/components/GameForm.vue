<script setup lang="ts">
import { ref, computed } from 'vue';
import type { Game, FinderArtworkImages } from '../api/games';
import { getGameLaunchCommand } from '../api/games';
import ArtworkPicker from './ArtworkPicker.vue';
import FormField from './FormField.vue';
import RunScripts from './RunScripts.vue';
import LibraryFileAttachments from './LibraryFileAttachments.vue';
import { useGamesStore } from '../stores/games';
import { DEFAULT_SERVER_CONFIGS, validateWorkspaceOperation } from '../blocky';

const props = defineProps<{
  /** Existing game to edit. Omit for create mode. */
  game?: Partial<Game> | null;
  /** Whether a submission is in progress. */
  submitting?: boolean;
  /** Error message to display. */
  error?: string;
  /** Custom submit button label. Defaults to "Save Changes" (edit) or "Create Game". */
  submitLabel?: string;
  /** Render as a multi-step wizard (create mode). Edit/import keep the single-page form. */
  wizard?: boolean;
}>();

const emit = defineEmits<{
  submit: [payload: Record<string, unknown>];
  cancel: [];
}>();

const store = useGamesStore();

// Run scripts editor — flushed before submit so pending block edits are saved.
const runScriptsRef = ref<InstanceType<typeof RunScripts> | null>(null);

const isEdit = computed(() => !!props.game);

const GAME_TYPES = [
  { value: 'FPS', label: 'FPS' },
  { value: 'RPG', label: 'RPG' },
  { value: 'Strategy', label: 'Strategy' },
  { value: 'Action', label: 'Action' },
  { value: 'Simulation', label: 'Simulation' },
  { value: 'Racing', label: 'Racing' },
  { value: 'Sports', label: 'Sports' },
  { value: 'Puzzle', label: 'Puzzle' },
  { value: 'Platformer', label: 'Platformer' },
  { value: 'Adventure', label: 'Adventure' },
  { value: 'MMO', label: 'MMO' },
  { value: 'Other', label: 'Other' },
  { value: 'archive', label: 'archive' },
  { value: 'custom', label: 'custom' },
];

// Snapshot the saved classification, just like the editable fields below.
const initialType = props.game?.storedType ?? props.game?.type ?? '';
const gameTypeOptions = computed(() =>
  initialType && !GAME_TYPES.some((option) => option.value === initialType)
    ? [...GAME_TYPES, { value: initialType, label: initialType }]
    : GAME_TYPES,
);

// Core fields
const form = ref({
  name: props.game?.name ?? '',
  description: props.game?.description ?? '',
  type: initialType,
  platform: props.game?.platform ?? 'archive',
  status: props.game?.status ?? 'Draft',
  executable: props.game?.executable ?? '',
  executables: props.game?.executables?.join(', ') ?? '',
  needsKey: props.game?.needsKey ?? false,
  steamGridDbId: props.game?.steamGridDbId ?? '',
  steamAppId: props.game?.steamAppId ?? '',
  rawgId: props.game?.rawgId ?? '',
  igdbId: props.game?.igdbId ?? '',
  gamedigType: props.game?.gamedigType ?? '',
  queryPort: props.game?.queryPort != null ? String(props.game.queryPort) : '',
});

// Run scripts — managed by RunScripts component
const scripts = ref<Record<string, string>>({
  install: props.game?.install ?? '',
  uninstall: props.game?.uninstall ?? '',
  prePlay: props.game?.prePlay ?? '',
  play: getGameLaunchCommand(props.game, 'play') ?? '',
  join: getGameLaunchCommand(props.game, 'join') ?? '',
  stop: props.game?.stop ?? '',
  query: props.game?.query ?? '',
});

// Blockly workspace state per script (serialized JSON objects)
type BlocklyState = Record<string, unknown>;
const blockly = ref<Record<string, BlocklyState>>({
  install: (props.game?.installBlockly ?? {}) as BlocklyState,
  uninstall: (props.game?.uninstallBlockly ?? {}) as BlocklyState,
  prePlay: (props.game?.prePlayBlockly ?? {}) as BlocklyState,
  play: (props.game?.playBlockly ?? {}) as BlocklyState,
  join: (props.game?.joinBlockly ?? {}) as BlocklyState,
  stop: (props.game?.stopBlockly ?? {}) as BlocklyState,
  query: (props.game?.queryBlockly ?? {}) as BlocklyState,
});

// Image fields
const IMAGE_FIELDS = ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;
type ImageField = (typeof IMAGE_FIELDS)[number];

const imageUrls = ref<Record<ImageField, string>>({
  icon: props.game?.icon ?? '',
  logo: props.game?.logo ?? '',
  headerImage: props.game?.headerImage ?? '',
  imageCard: props.game?.imageCard ?? '',
  heroImage: props.game?.heroImage ?? '',
});

const imageUploading = ref<Record<ImageField, boolean>>({
  icon: false,
  logo: false,
  headerImage: false,
  imageCard: false,
  heroImage: false,
});

const showArtworkPicker = ref(false);

function applyArtwork(images: FinderArtworkImages, steamGridDbId: string) {
  for (const field of ['imageCard', 'heroImage', 'logo', 'icon'] as const) {
    if (images[field]) imageUrls.value[field] = images[field];
  }
  form.value.steamGridDbId = steamGridDbId;
  showArtworkPicker.value = false;
}

async function onImageChange(field: ImageField, event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  imageUploading.value[field] = true;
  try {
    const result = await store.uploadImages({ [field]: file });
    imageUrls.value[field] = result[field] || '';
  } catch {
    input.value = '';
  } finally {
    imageUploading.value[field] = false;
  }
}

function removeImage(field: ImageField) {
  imageUrls.value[field] = '';
}

// Archive upload state
const archiveUrl = ref(props.game?.archive ?? '');
const archiveUploading = ref(false);

async function onArchiveChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  archiveUploading.value = true;
  try {
    archiveUrl.value = await store.uploadArchive(file);
  } catch {
    input.value = '';
  } finally {
    archiveUploading.value = false;
  }
}

function removeArchive() {
  archiveUrl.value = '';
}

// Create-game wizard: daisyUI steps with a sticky Prev/Next bar. Step panels
// stay mounted (v-show) so Blockly drafts and uploads survive step switches.
const wizardSteps = [
  { key: 'basics', label: 'Basics' },
  { key: 'images', label: 'Images' },
  { key: 'archive', label: 'Archive' },
  { key: 'details', label: 'Details' },
  { key: 'scripts', label: 'Scripts' },
] as const;

const currentStep = ref(0);
// Highest step reached so far. Header jumps may only target visited steps, so
// a step blocked by Next validation cannot be skipped by clicking ahead.
const furthestStep = ref(0);
const formRef = ref<HTMLFormElement | null>(null);
const stepPanels = ref<(HTMLElement | null)[]>([]);

function setStepPanel(index: number, el: unknown) {
  stepPanels.value[index] = (el as HTMLElement | null) ?? null;
}

function stepControls(index: number): HTMLInputElement[] {
  const panel = stepPanels.value[index];
  if (!panel) return [];
  return Array.from(panel.querySelectorAll<HTMLInputElement>('input, select, textarea'));
}

function isStepValid(index: number): boolean {
  const panel = stepPanels.value[index];
  if (panel) return stepControls(index).every((control) => control.checkValidity());
  // Fallback for non-DOM contexts: the only required fields live on Basics.
  if (index === 0) return Boolean(form.value.name && form.value.type && form.value.platform);
  return true;
}

function reportStepValidity(index: number) {
  for (const control of stepControls(index)) {
    if (!control.checkValidity()) {
      control.reportValidity();
      return;
    }
  }
}

function enterStep(index: number) {
  currentStep.value = Math.min(Math.max(index, 0), wizardSteps.length - 1);
  furthestStep.value = Math.max(furthestStep.value, currentStep.value);
  formRef.value?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// Header click: only jump to steps already visited (backwards or revisits).
function goToStep(index: number) {
  const target = Math.min(Math.max(index, 0), wizardSteps.length - 1);
  if (target > furthestStep.value) return;
  enterStep(target);
}

function nextStep() {
  if (!isStepValid(currentStep.value)) {
    reportStepValidity(currentStep.value);
    return;
  }
  enterStep(currentStep.value + 1);
}

function prevStep() {
  enterStep(currentStep.value - 1);
}

function onFormSubmit() {
  if (props.wizard) {
    for (let index = 0; index < wizardSteps.length; index++) {
      if (!isStepValid(index)) {
        goToStep(index);
        // Report after the target panel is visible again.
        void Promise.resolve().then(() => reportStepValidity(index));
        return;
      }
    }
  }
  onSubmit();
}

const scriptError = ref('');

function onSubmit() {
  // Flush any block edits that have not emitted a change event yet.
  try {
    runScriptsRef.value?.flush();
    validateWorkspaceOperation(blockly.value.prePlay, 'prePlay');
    validateWorkspaceOperation(blockly.value.join, 'join');
    scriptError.value = '';
  } catch (error) {
    scriptError.value = error instanceof Error ? error.message : 'Invalid workspace';
    if (props.wizard) {
      currentStep.value = wizardSteps.length - 1;
      furthestStep.value = Math.max(furthestStep.value, currentStep.value);
    }
    return;
  }

  const payload: Record<string, unknown> = {
    name: form.value.name,
    description: form.value.description || undefined,
    type: form.value.type,
    platform: form.value.platform,
    status: form.value.status,
    executable: form.value.executable || undefined,
    executables: form.value.executables
      ? form.value.executables.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined,
    needsKey: form.value.needsKey,
    steamGridDbId: form.value.steamGridDbId || undefined,
    steamAppId: form.value.steamAppId || undefined,
    rawgId: form.value.rawgId || undefined,
    igdbId: form.value.igdbId || undefined,
    gamedigType: form.value.gamedigType.trim() || (props.game ? null : undefined),
    queryPort: form.value.queryPort ? Number(form.value.queryPort) : undefined,
    archive: archiveUrl.value || (props.game?.archive ? null : undefined),
    // Send null (not undefined) when a script is cleared, so the partial
    // update persists NULL instead of leaving the stored script unchanged.
    install: scripts.value.install || null,
    uninstall: scripts.value.uninstall || null,
    prePlay: scripts.value.prePlay || null,
    play: scripts.value.play || null,
    join: scripts.value.join || null,
    stop: scripts.value.stop || null,
    query: scripts.value.query || null,
    installBlockly: Object.keys(blockly.value.install).length ? blockly.value.install : undefined,
    uninstallBlockly: Object.keys(blockly.value.uninstall).length ? blockly.value.uninstall : undefined,
    prePlayBlockly: Object.keys(blockly.value.prePlay).length ? blockly.value.prePlay : null,
    playBlockly: Object.keys(blockly.value.play).length ? blockly.value.play : undefined,
    joinBlockly: Object.keys(blockly.value.join).length ? blockly.value.join : null,
    stopBlockly: Object.keys(blockly.value.stop).length ? blockly.value.stop : undefined,
    queryBlockly: Object.keys(blockly.value.query).length ? blockly.value.query : undefined,
  };

  for (const field of IMAGE_FIELDS) {
    if (imageUrls.value[field]) {
      payload[field] = imageUrls.value[field];
    } else if (props.game?.[field]) {
      // Clear saved artwork, but omit initially empty fields so finder defaults still apply.
      payload[field] = null;
    }
  }

  emit('submit', payload);
}
</script>

<template>
  <form ref="formRef" @submit.prevent="onFormSubmit" :novalidate="wizard" class="flex flex-col gap-6">
    <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>

    <!-- Wizard step indicator -->
    <ul v-if="wizard" class="steps w-full">
      <li
        v-for="(step, index) in wizardSteps"
        :key="step.key"
        class="step"
        :class="index <= currentStep ? 'step-primary' : ''"
      >
        <button
          type="button"
          class="cursor-pointer disabled:cursor-not-allowed"
          :disabled="index > furthestStep"
          @click="goToStep(index)"
        >{{ step.label }}</button>
      </li>
    </ul>

    <!-- Step 1: Basics -->
    <div v-show="!wizard || currentStep === 0" :ref="(el) => setStepPanel(0, el)" class="flex flex-col gap-6">
    <!-- Basic Info -->
    <div class="card bg-base-100 shadow-md">
      <div class="card-body">
        <h2 class="card-title">Basic Info</h2>

        <FormField
          v-model="form.name"
          label="Name"
          id="name"
          name="name"
          required
        />

        <FormField
          v-model="form.description"
          label="Description"
          id="description"
          name="description"
          variant="textarea"
          :rows="4"
        />

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            v-model="form.type"
            label="Type"
            id="type"
            name="type"
            variant="select"
            :options="gameTypeOptions"
            required
          />

          <FormField
            v-model="form.platform"
            label="Platform"
            id="platform"
            name="platform"
            variant="select"
            :options="[
              { value: 'steam', label: 'steam' },
              { value: 'archive', label: 'archive' },
            ]"
            required
          />

          <FormField
            v-model="form.status"
            label="Status"
            id="status"
            name="status"
            variant="select"
            :options="[
              { value: 'Draft', label: 'Draft' },
              { value: 'Published', label: 'Published' },
            ]"
          />
        </div>
      </div>
    </div>

    </div>

    <!-- Step 2: Images -->
    <div v-show="!wizard || currentStep === 1" :ref="(el) => setStepPanel(1, el)" class="flex flex-col gap-6">
    <!-- Images -->
    <div class="card bg-base-100 shadow-md">
      <div class="card-body">
        <div class="flex items-center justify-between gap-4">
          <h2 class="card-title">Images</h2>
          <button v-if="game?.id" type="button" class="btn btn-sm btn-outline"
            :disabled="submitting || Object.values(imageUploading).some(Boolean)"
            @click="showArtworkPicker = true">Pick Artwork</button>
        </div>

        <Teleport to="body">
          <ArtworkPicker v-if="showArtworkPicker" :name="form.name" :steam-grid-db-id="form.steamGridDbId"
            @apply="applyArtwork" @close="showArtworkPicker = false" />
        </Teleport>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div v-for="field in IMAGE_FIELDS" :key="field" class="flex flex-col gap-2">
            <label :for="`file-${field}`" class="label">
              <span class="label-text">{{ field }}</span>
            </label>

            <div v-if="imageUrls[field]" class="relative">
              <img
                :src="imageUrls[field]"
                :alt="`${field} preview`"
                class="w-full h-32 object-cover rounded-lg border border-base-300"
              />
              <button
                type="button"
                class="btn btn-xs btn-error absolute top-2 right-2"
                @click="removeImage(field)"
              >
                Remove
              </button>
            </div>

            <input
              :id="`file-${field}`"
              type="file"
              accept="image/*"
              :disabled="imageUploading[field]"
              class="file-input file-input-bordered w-full"
              @change="onImageChange(field, $event)"
            />
            <span v-if="imageUploading[field]" class="text-xs opacity-60 flex items-center gap-1">
              <span class="loading loading-spinner loading-xs"></span>
              Uploading...
            </span>
          </div>
        </div>
      </div>
    </div>

    </div>

    <!-- Step 3: Archive -->
    <div v-show="!wizard || currentStep === 2" :ref="(el) => setStepPanel(2, el)" class="flex flex-col gap-6">
    <!-- Archive -->
    <div class="card bg-base-100 shadow-md">
      <div class="card-body">
        <h2 class="card-title">Archive</h2>

        <div v-if="archiveUrl" class="flex items-center gap-3 p-3 bg-base-200 rounded-lg">
          <span class="text-sm truncate flex-1">{{ archiveUrl }}</span>
          <a
            :href="archiveUrl"
            target="_blank"
            rel="noopener"
            class="btn btn-sm btn-outline"
          >
            Download
          </a>
          <button type="button" class="btn btn-sm btn-error" @click="removeArchive">
            Remove
          </button>
        </div>

        <input
          id="file-archive"
          type="file"
          accept=".zip"
          :disabled="archiveUploading"
          class="file-input file-input-bordered w-full"
          @change="onArchiveChange"
        />
        <span v-if="archiveUploading" class="text-xs opacity-60 flex items-center gap-1">
          <span class="loading loading-spinner loading-xs"></span>
          Uploading archive...
        </span>
      </div>
    </div>

    <LibraryFileAttachments
      v-if="game?.id"
      :target="{ kind: 'game', id: game.id }"
      editable
      :disabled="submitting || archiveUploading || Object.values(imageUploading).some(Boolean)"
    />
    </div>

    <!-- Step 4: Details -->
    <div v-show="!wizard || currentStep === 3" :ref="(el) => setStepPanel(3, el)" class="flex flex-col gap-6">
    <!-- External IDs -->
    <div class="card bg-base-100 shadow-md">
      <div class="card-body">
        <h2 class="card-title">External IDs</h2>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            v-model="form.rawgId"
            label="RAWG ID"
            id="rawgId"
            name="rawgId"
            placeholder="e.g. 327"
          />
          <FormField
            v-model="form.igdbId"
            label="IGDB ID"
            id="igdbId"
            name="igdbId"
            placeholder="e.g. 1942"
          />
          <FormField
            v-model="form.steamGridDbId"
            label="SteamGridDB ID"
            id="steamGridDbId"
            name="steamGridDbId"
            placeholder="e.g. 12345"
          />
          <FormField
            v-model="form.steamAppId"
            label="Steam App ID"
            id="steamAppId"
            name="steamAppId"
            placeholder="e.g. 400"
          />
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            v-model="form.gamedigType"
            label="GameDig Type"
            id="gamedigType"
            name="gamedigType"
            placeholder="e.g. minecraft, valve, tf2"
          />
          <FormField
            v-model="form.queryPort"
            label="Query Port"
            id="queryPort"
            name="queryPort"
            type="number"
            placeholder="e.g. 25565"
          />
        </div>
      </div>
    </div>

    <!-- Executables -->
    <div class="card bg-base-100 shadow-md">
      <div class="card-body">
        <h2 class="card-title">Executables</h2>

        <FormField
          v-model="form.executable"
          label="Primary Executable"
          id="executable"
          name="executable"
          placeholder="e.g. game.exe"
        />

        <FormField
          v-model="form.executables"
          label="Additional Executables (comma-separated)"
          id="executables"
          name="executables"
          placeholder="e.g. game.exe, launcher.exe, server.exe"
        />

        <label class="label cursor-pointer justify-start gap-2">
          <input
            id="needsKey"
            name="needsKey"
            v-model="form.needsKey"
            type="checkbox"
            class="checkbox"
          />
          <span class="label-text">Requires Key</span>
        </label>
      </div>
    </div>

    </div>

    <!-- Step 5: Scripts -->
    <div v-show="!wizard || currentStep === 4" :ref="(el) => setStepPanel(4, el)" class="flex flex-col gap-6">
    <!-- Run Scripts -->
    <RunScripts
      ref="runScriptsRef"
      editor-type="game"
      script-target="game"
      :include-game-key="form.needsKey"
      :server-configs="DEFAULT_SERVER_CONFIGS"
      :custom-vars="true"
      :install="scripts.install"
      :uninstall="scripts.uninstall"
      :pre-play="scripts.prePlay"
      :play="scripts.play"
      :join="scripts.join"
      :stop="scripts.stop"
      :query="scripts.query"
      :install-blockly="props.game?.installBlockly"
      :uninstall-blockly="props.game?.uninstallBlockly"
      :pre-play-blockly="props.game?.prePlayBlockly"
      :play-blockly="props.game?.playBlockly"
      :join-blockly="props.game?.joinBlockly"
      :stop-blockly="props.game?.stopBlockly"
      :query-blockly="props.game?.queryBlockly"
      @change="scripts = $event"
      @update:blockly="blockly = $event"
    />
    </div>

    <!-- Actions -->
    <p v-if="scriptError" class="text-error text-sm" role="alert">{{ scriptError }}</p>
    <div
      v-if="wizard"
      class="sticky bottom-0 z-30 flex items-center gap-2 border-t border-base-300 bg-base-100/95 px-4 py-3 backdrop-blur"
    >
      <button type="button" class="btn btn-ghost" :disabled="currentStep === 0" @click="prevStep">
        Prev
      </button>
      <div class="flex-1"></div>
      <button type="button" class="btn btn-ghost" @click="emit('cancel')">
        Cancel
      </button>
      <button
        v-if="currentStep < wizardSteps.length - 1"
        type="button"
        class="btn btn-primary"
        @click="nextStep"
      >
        Next
      </button>
      <button v-else type="submit" class="btn btn-primary" :disabled="submitting">
        <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
        {{ submitLabel || 'Create Game' }}
      </button>
    </div>
    <div v-else class="flex gap-2">
      <button type="submit" class="btn btn-primary" :disabled="submitting">
        <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
        {{ submitLabel || (isEdit ? 'Save Changes' : 'Create Game') }}
      </button>
      <button type="button" class="btn btn-ghost" @click="emit('cancel')">
        Cancel
      </button>
    </div>
  </form>
</template>
