<script setup lang="ts">
import { ref, computed } from 'vue';
import type { Game } from '../api/games';
import FormField from './FormField.vue';
import { useGamesStore } from '../stores/games';

const props = defineProps<{
  /** Existing game to edit. Omit for create mode. */
  game?: Game | null;
  /** Whether a submission is in progress. */
  submitting?: boolean;
  /** Error message to display. */
  error?: string;
}>();

const emit = defineEmits<{
  submit: [payload: Record<string, unknown>];
  cancel: [];
}>();

const store = useGamesStore();

const isEdit = computed(() => !!props.game);

// Core fields
const form = ref({
  name: props.game?.name ?? '',
  description: props.game?.description ?? '',
  type: props.game?.type ?? '',
  status: props.game?.status ?? 'Draft',
  executable: props.game?.executable ?? '',
  executables: props.game?.executables?.join(', ') ?? '',
  needsKey: props.game?.needsKey ?? false,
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

async function onImageChange(field: ImageField, event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  imageUploading.value[field] = true;
  try {
    const result = await store.uploadImages({ [field]: file });
    imageUrls.value[field] = result[field] || '';
  } catch {
    // Reset file input on failure
    input.value = '';
  } finally {
    imageUploading.value[field] = false;
  }
}

function removeImage(field: ImageField) {
  imageUrls.value[field] = '';
}

function onSubmit() {
  const payload: Record<string, unknown> = {
    name: form.value.name,
    description: form.value.description || undefined,
    type: form.value.type,
    status: form.value.status,
    executable: form.value.executable || undefined,
    executables: form.value.executables
      ? form.value.executables.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined,
    needsKey: form.value.needsKey,
  };

  // Only include image URLs if they have a value
  for (const field of IMAGE_FIELDS) {
    if (imageUrls.value[field]) {
      payload[field] = imageUrls.value[field];
    }
  }

  emit('submit', payload);
}
</script>

<template>
  <form @submit.prevent="onSubmit" class="flex flex-col gap-4 max-w-2xl">
    <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>

    <!-- Basic Info -->
    <FormField
      v-model="form.name"
      label="Name"
      :id="`game-form-name-${isEdit ? 'edit' : 'new'}`"
      name="name"
      required
    />

    <FormField
      v-model="form.description"
      label="Description"
      :id="`game-form-description-${isEdit ? 'edit' : 'new'}`"
      name="description"
      variant="textarea"
      :rows="4"
    />

    <div class="grid grid-cols-2 gap-4">
      <FormField
        v-model="form.type"
        label="Type"
        :id="`game-form-type-${isEdit ? 'edit' : 'new'}`"
        name="type"
        required
      />

      <FormField
        v-model="form.status"
        label="Status"
        :id="`game-form-status-${isEdit ? 'edit' : 'new'}`"
        name="status"
        variant="select"
        :options="[
          { value: 'Draft', label: 'Draft' },
          { value: 'Published', label: 'Published' },
        ]"
      />
    </div>

    <!-- Images -->
    <div class="divider">Images</div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div v-for="field in IMAGE_FIELDS" :key="field" class="flex flex-col gap-2">
        <label class="label">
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

    <!-- Executables -->
    <div class="divider">Executables</div>

    <FormField
      v-model="form.executable"
      label="Primary Executable"
      :id="`game-form-executable-${isEdit ? 'edit' : 'new'}`"
      name="executable"
      placeholder="e.g. game.exe"
    />

    <FormField
      v-model="form.executables"
      label="Additional Executables (comma-separated)"
      :id="`game-form-executables-${isEdit ? 'edit' : 'new'}`"
      name="executables"
      placeholder="e.g. game.exe, launcher.exe, server.exe"
    />

    <label class="label cursor-pointer justify-start gap-2">
      <input
        :id="`game-form-needs-key-${isEdit ? 'edit' : 'new'}`"
        name="needsKey"
        v-model="form.needsKey"
        type="checkbox"
        class="checkbox"
      />
      <span class="label-text">Requires Key</span>
    </label>

    <!-- Actions -->
    <div class="flex gap-2 mt-4">
      <button type="submit" class="btn btn-primary" :disabled="submitting">
        <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
        {{ isEdit ? 'Save Changes' : 'Create Game' }}
      </button>
      <button type="button" class="btn btn-ghost" @click="emit('cancel')">
        Cancel
      </button>
    </div>
  </form>
</template>
