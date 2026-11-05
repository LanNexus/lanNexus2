<script setup lang="ts">
import { ref, computed, watch, watchEffect } from 'vue';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import FormField from './FormField.vue';
import { getAvatarUrl } from '../api/avatars';

const emit = defineEmits<{ (e: 'update:options', value: Record<string, unknown>): void }>();

const auth = useAuthStore();
const { user } = storeToRefs(auth);

// Optional override for save behavior (e.g. admin editing another user).
// Defaults to updating the current user's own profile.
const props = defineProps<{
  saveHandler?: (avatarOptions: Record<string, unknown>) => Promise<void>;
  hideActions?: boolean;
}>();

// ---------------------------------------------------------------------------
// Option enums (DiceBear avataaars)
// ---------------------------------------------------------------------------
const CLOTHING_OPTIONS = [
  { value: 'blazerAndShirt', label: 'Blazer & Shirt' },
  { value: 'blazerAndSweater', label: 'Blazer & Sweater' },
  { value: 'collarAndSweater', label: 'Collar & Sweater' },
  { value: 'graphicShirt', label: 'Graphic Shirt' },
  { value: 'hoodie', label: 'Hoodie' },
  { value: 'overall', label: 'Overall' },
  { value: 'shirtCrewNeck', label: 'Crew Neck' },
  { value: 'shirtScoopNeck', label: 'Scoop Neck' },
  { value: 'shirtVNeck', label: 'V-Neck' },
];

const TOP_OPTIONS = [
  { value: 'noHair', label: 'No Hair' },
  { value: 'eyepatch', label: 'Eyepatch' },
  { value: 'hat', label: 'Hat' },
  { value: 'hijab', label: 'Hijab' },
  { value: 'turban', label: 'Turban' },
  { value: 'winterHat1', label: 'Winter Hat' },
  { value: 'winterHat2', label: 'Winter Hat (Beanie)' },
  { value: 'winterHat3', label: 'Winter Hat (Color)' },
  { value: 'winterHat4', label: 'Winter Hat (Tall)' },
  { value: 'bigHair', label: 'Big Hair' },
  { value: 'bob', label: 'Bob' },
  { value: 'bun', label: 'Bun' },
  { value: 'curly', label: 'Curly' },
  { value: 'curvy', label: 'Curvy' },
  { value: 'dreads', label: 'Dreads' },
  { value: 'frida', label: 'Frida' },
  { value: 'fro', label: 'Fro' },
  { value: 'froBand', label: 'Fro Band' },
  { value: 'longButNotTooLong', label: 'Long (Medium)' },
  { value: 'miaWallace', label: 'Mia Wallace' },
  { value: 'shavedSides', label: 'Shaved Sides' },
  { value: 'straight', label: 'Straight' },
  { value: 'straight2', label: 'Straight (Long)' },
  { value: 'straightStrand', label: 'Straight Strand' },
  { value: 'dreadShort', label: 'Short Dreads' },
  { value: 'shortCurly', label: 'Short Curly' },
  { value: 'shortRound', label: 'Short Round' },
  { value: 'shortWaved', label: 'Short Waved' },
  { value: 'shortFlat', label: 'Short Flat' },
  { value: 'shortAngle', label: 'Short Angle' },
  { value: 'sideShorterSides', label: 'Shorter Sides' },
  { value: 'shortBangs', label: 'Short Bangs' },
  { value: 'shortCaesar', label: 'Short Caesar' },
  { value: 'shortCaesarSidePart', label: 'Short Caesar (Side Part)' },
];

const EYEBROW_OPTIONS = [
  { value: 'angry', label: 'Angry' },
  { value: 'angryNatural', label: 'Angry (Natural)' },
  { value: 'default', label: 'Default' },
  { value: 'defaultNatural', label: 'Default (Natural)' },
  { value: 'flatNatural', label: 'Flat (Natural)' },
  { value: 'frownNatural', label: 'Frown (Natural)' },
  { value: 'raisedExcited', label: 'Raised Excited' },
  { value: 'raisedExcitedNatural', label: 'Raised Excited (Natural)' },
  { value: 'sadConcerned', label: 'Sad Concerned' },
  { value: 'sadConcernedNatural', label: 'Sad Concerned (Natural)' },
  { value: 'unibrowNatural', label: 'Unibrow' },
  { value: 'upDown', label: 'Up Down' },
  { value: 'upDownNatural', label: 'Up Down (Natural)' },
];

const EYES_OPTIONS = [
  { value: 'closed', label: 'Closed' },
  { value: 'cry', label: 'Cry' },
  { value: 'default', label: 'Default' },
  { value: 'eyeRoll', label: 'Eye Roll' },
  { value: 'happy', label: 'Happy' },
  { value: 'hearts', label: 'Hearts' },
  { value: 'side', label: 'Side' },
  { value: 'squint', label: 'Squint' },
  { value: 'surprised', label: 'Surprised' },
  { value: 'wink', label: 'Wink' },
  { value: 'winkWacky', label: 'Wink (Wacky)' },
];

const MOUTH_OPTIONS = [
  { value: 'concerned', label: 'Concerned' },
  { value: 'default', label: 'Default' },
  { value: 'disbelief', label: 'Disbelief' },
  { value: 'eating', label: 'Eating' },
  { value: 'grimace', label: 'Grimace' },
  { value: 'sad', label: 'Sad' },
  { value: 'screamOpen', label: 'Scream' },
  { value: 'serious', label: 'Serious' },
  { value: 'smile', label: 'Smile' },
  { value: 'tongue', label: 'Tongue' },
  { value: 'twinkle', label: 'Twinkle' },
  { value: 'vomit', label: 'Vomit' },
];

const ACCESSORIES_OPTIONS = [
  { value: 'blank', label: 'None' },
  { value: 'kurt', label: 'Kurt' },
  { value: 'prescription01', label: 'Prescription (Classic)' },
  { value: 'prescription02', label: 'Prescription (Round)' },
  { value: 'round', label: 'Round' },
  { value: 'sunglasses', label: 'Sunglasses' },
  { value: 'wayfarers', label: 'Wayfarers' },
];

const FACIAL_HAIR_OPTIONS = [
  { value: 'blank', label: 'None' },
  { value: 'beardMedium', label: 'Beard (Medium)' },
  { value: 'beardLight', label: 'Beard (Light)' },
  { value: 'beardMagestic', label: 'Beard (Majestic)' },
  { value: 'moustacheFancy', label: 'Moustache (Fancy)' },
  { value: 'moustacheMagnum', label: 'Moustache (Magnum)' },
];

const BACKGROUND_TYPES = [
  { value: 'solid', label: 'Solid' },
  { value: 'gradient', label: 'Gradient' },
];

// ---------------------------------------------------------------------------
// Curated color palettes for randomize / presets
// ---------------------------------------------------------------------------
const BG_COLORS = ['b6e3f4', 'd1d4f9', 'ffd5dc', 'ffdfbf', 'c0aede', 'ffffff', 'f0f0f0', '27465c', '4a2c5e'];
const SKIN_COLORS = ['ae5d29', 'd08b5b', 'f8d5c2', 'f5c9a8', 'c68642', '8d5524', '613a1f'];
const HAIR_COLORS = ['2c130c', '4a2c1a', '724133', 'a55728', 'b58143', 'd6b370', 'e8e1e1', 'f5f5dc', '541106'];
const CLOTHES_COLORS = ['262e33', '65c9ff', '5199e4', '25557c', '929591', '5e5e5e', 'e9e9e9', 'f79f1c', 'e6475a'];
const FACIAL_HAIR_COLORS = ['2c130c', '4a2c1a', '724133', 'a55728', 'b58143', 'd6b370', 'e8e1e1'];

// ---------------------------------------------------------------------------
// Reactive avatar options
// ---------------------------------------------------------------------------
interface AvatarOptions {
  seed: string;
  backgroundColor: string;
  backgroundType: string;
  skinColor: string;
  clothing: string;
  clothesColor: string;
  top: string;
  hairColor: string;
  eyebrows: string;
  eyes: string;
  mouth: string;
  accessories: string;
  accessoriesProbability: number;
  accessoriesColor: string;
  facialHair: string;
  facialHairProbability: number;
  facialHairColor: string;
  flip: boolean;
}

function randomFrom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

function defaultOptions(): AvatarOptions {
  const seed = user.value?.displayName || user.value?.email || 'user';
  return {
    seed,
    backgroundColor: randomFrom(BG_COLORS),
    backgroundType: 'solid',
    skinColor: randomFrom(SKIN_COLORS),
    clothing: 'blazerAndShirt',
    clothesColor: randomFrom(CLOTHES_COLORS),
    top: 'shortWaved',
    hairColor: randomFrom(HAIR_COLORS),
    eyebrows: 'default',
    eyes: 'default',
    mouth: 'smile',
    accessories: 'blank',
    accessoriesProbability: 0,
    accessoriesColor: '262e33',
    facialHair: 'blank',
    facialHairProbability: 0,
    facialHairColor: randomFrom(FACIAL_HAIR_COLORS),
    flip: false,
  };
}

const options = ref<AvatarOptions>(
  (user.value?.avatarOptions as unknown as AvatarOptions) || defaultOptions(),
);

// Re-seed if user loads after mount
watch(user, (u) => {
  if (u?.avatarOptions) {
    options.value = u.avatarOptions as unknown as AvatarOptions;
  }
});

// Emit options on every change so parent can collect them
watch(
  options,
  (val) => {
    emit('update:options', val as unknown as Record<string, unknown>);
  },
  { deep: true, immediate: true },
);

// Auto-zero probability when "None" is selected, restore to 100 when a real option is picked
watch(
  () => options.value.accessories,
  (val) => {
    options.value.accessoriesProbability = val === 'blank' ? 0 : 100;
  },
);
watch(
  () => options.value.facialHair,
  (val) => {
    options.value.facialHairProbability = val === 'blank' ? 0 : 100;
  },
);

// Ensure probabilities are in sync with selections (covers loading saved options
// that may not have these fields yet)
watchEffect(() => {
  if (options.value.accessoriesProbability === undefined) {
    options.value.accessoriesProbability = options.value.accessories === 'blank' ? 0 : 100;
  }
  if (options.value.accessoriesColor === undefined) {
    options.value.accessoriesColor = '262e33';
  }
  if (options.value.facialHairProbability === undefined) {
    options.value.facialHairProbability = options.value.facialHair === 'blank' ? 0 : 100;
  }
});

// ---------------------------------------------------------------------------
// Live preview URL
// ---------------------------------------------------------------------------
const previewUrl = computed(() =>
  getAvatarUrl(options.value as unknown as Record<string, unknown>, 'svg'),
);

// ---------------------------------------------------------------------------
// Hex helpers — HTML color input needs '#', DiceBear stores without
// ---------------------------------------------------------------------------
function toHex(hex: string): string {
  if (!hex) return '#000000';
  return hex.startsWith('#') ? hex : `#${hex}`;
}

function stripHash(hex: string): string {
  return hex?.replace(/^#/, '') ?? '';
}

// ---------------------------------------------------------------------------
// Randomize
// ---------------------------------------------------------------------------
function randomize(): void {
  const accessories = randomFrom(ACCESSORIES_OPTIONS).value;
  const facialHair = randomFrom(FACIAL_HAIR_OPTIONS).value;
  options.value = {
    seed: options.value.seed,
    backgroundColor: randomFrom(BG_COLORS),
    backgroundType: Math.random() > 0.5 ? 'gradient' : 'solid',
    skinColor: randomFrom(SKIN_COLORS),
    clothing: randomFrom(CLOTHING_OPTIONS).value,
    clothesColor: randomFrom(CLOTHES_COLORS),
    top: randomFrom(TOP_OPTIONS).value,
    hairColor: randomFrom(HAIR_COLORS),
    eyebrows: randomFrom(EYEBROW_OPTIONS).value,
    eyes: randomFrom(EYES_OPTIONS).value,
    mouth: randomFrom(MOUTH_OPTIONS).value,
    accessories,
    accessoriesProbability: accessories === 'blank' ? 0 : 100,
    accessoriesColor: randomFrom(CLOTHES_COLORS),
    facialHair,
    facialHairProbability: facialHair === 'blank' ? 0 : 100,
    facialHairColor: randomFrom(FACIAL_HAIR_COLORS),
    flip: Math.random() > 0.5,
  };
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------
const saveError = ref('');
const saveSuccess = ref('');
const saving = ref(false);

async function saveAvatar() {
  saveError.value = '';
  saveSuccess.value = '';
  saving.value = true;
  try {
    const avatarOptions = options.value as unknown as Record<string, unknown>;
    if (props.saveHandler) {
      await props.saveHandler(avatarOptions);
    } else {
      await auth.updateProfile({ avatarOptions });
    }
    saveSuccess.value = 'Avatar saved successfully';
  } catch (err: any) {
    saveError.value = err?.response?.data?.message || 'Failed to save avatar';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="card bg-base-100 shadow-md">
    <div class="card-body">
      <h2 class="card-title">Avatar</h2>
      <p class="text-sm opacity-70 mb-2">Customize your profile picture.</p>

      <!-- Alerts -->
      <div v-if="saveError" class="alert alert-error text-sm py-2">{{ saveError }}</div>
      <div v-if="saveSuccess" class="alert alert-success text-sm py-2">{{ saveSuccess }}</div>

      <!-- Main layout: preview + controls side-by-side -->
      <div class="flex flex-col lg:flex-row gap-6 mt-4">
        <!-- Preview (left on desktop, top on mobile) -->
        <div class="flex flex-col items-center gap-3 lg:sticky lg:top-4 lg:self-start shrink-0">
          <div class="avatar">
            <div class="w-40 h-40 rounded-xl ring ring-base-300 ring-offset-base-100 ring-offset-2 overflow-hidden bg-base-300">
              <img
                :src="previewUrl"
                alt="Avatar preview"
                class="w-full h-full object-cover"
              />
            </div>
          </div>
          <button class="btn btn-ghost btn-sm" @click="randomize">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            Randomize
          </button>
        </div>

        <!-- Controls (right on desktop, below on mobile) -->
        <div class="flex-1 min-w-0 flex flex-col gap-5">
          <!-- Identity -->
          <div class="flex flex-col gap-3">
            <div class="divider text-xs font-semibold uppercase tracking-wide opacity-50">Identity</div>
            <FormField
              v-model="options.seed"
              label="Seed"
              id="avatarSeed"
              name="avatarSeed"
              type="text"
              placeholder="Your name or a word"
            />
            <label class="label cursor-pointer justify-start gap-2">
              <input type="checkbox" class="checkbox checkbox-sm" v-model="options.flip" />
              <span class="label-text text-sm">Flip horizontally</span>
            </label>
          </div>

          <!-- Appearance -->
          <div class="divider text-xs font-semibold uppercase tracking-wide opacity-50">Appearance</div>

          <div class="flex flex-col gap-3">
            <!-- Skin Color -->
            <div>
              <span class="label-text block mb-1.5">Skin Tone</span>
              <div class="flex items-center gap-2 flex-wrap">
                <input
                  type="color"
                  :value="toHex(options.skinColor)"
                  @input="options.skinColor = stripHash(($event.target as HTMLInputElement).value)"
                  class="w-8 h-8 rounded cursor-pointer border border-base-300"
                />
                <div class="flex gap-1 flex-wrap">
                  <button
                    v-for="c in SKIN_COLORS"
                    :key="c"
                    class="w-6 h-6 rounded border border-base-300 hover:scale-110 transition-transform"
                    :class="{ 'ring-2 ring-primary ring-offset-1': options.skinColor === c }"
                    :style="{ backgroundColor: `#${c}` }"
                    @click="options.skinColor = c"
                    :title="`#${c}`"
                  />
                </div>
              </div>
            </div>

            <!-- Background Color -->
            <div>
              <span class="label-text block mb-1.5">Background</span>
              <div class="flex items-center gap-2 flex-wrap">
                <input
                  type="color"
                  :value="toHex(options.backgroundColor)"
                  @input="options.backgroundColor = stripHash(($event.target as HTMLInputElement).value)"
                  class="w-8 h-8 rounded cursor-pointer border border-base-300"
                />
                <div class="flex gap-1 flex-wrap">
                  <button
                    v-for="c in BG_COLORS"
                    :key="c"
                    class="w-6 h-6 rounded border border-base-300 hover:scale-110 transition-transform"
                    :class="{ 'ring-2 ring-primary ring-offset-1': options.backgroundColor === c }"
                    :style="{ backgroundColor: `#${c}` }"
                    @click="options.backgroundColor = c"
                    :title="`#${c}`"
                  />
                </div>
              </div>
            </div>

            <!-- Background Type -->
            <FormField
              v-model="options.backgroundType"
              label="Background Type"
              id="backgroundType"
              name="backgroundType"
              variant="select"
              :options="BACKGROUND_TYPES"
            />

            <!-- Clothing -->
            <FormField
              v-model="options.clothing"
              label="Clothing"
              id="clothing"
              name="clothing"
              variant="select"
              :options="CLOTHING_OPTIONS"
            />

            <!-- Clothes Color -->
            <div>
              <span class="label-text block mb-1.5">Clothing Color</span>
              <div class="flex items-center gap-2 flex-wrap">
                <input
                  type="color"
                  :value="toHex(options.clothesColor)"
                  @input="options.clothesColor = stripHash(($event.target as HTMLInputElement).value)"
                  class="w-8 h-8 rounded cursor-pointer border border-base-300"
                />
                <div class="flex gap-1 flex-wrap">
                  <button
                    v-for="c in CLOTHES_COLORS"
                    :key="c"
                    class="w-6 h-6 rounded border border-base-300 hover:scale-110 transition-transform"
                    :class="{ 'ring-2 ring-primary ring-offset-1': options.clothesColor === c }"
                    :style="{ backgroundColor: `#${c}` }"
                    @click="options.clothesColor = c"
                    :title="`#${c}`"
                  />
                </div>
              </div>
            </div>
          </div>

          <!-- Hair -->
          <div class="divider text-xs font-semibold uppercase tracking-wide opacity-50">Hair</div>

          <div class="flex flex-col gap-3">
            <FormField
              v-model="options.top"
              label="Hair Style"
              id="top"
              name="top"
              variant="select"
              :options="TOP_OPTIONS"
            />

            <!-- Hair Color -->
            <div>
              <span class="label-text block mb-1.5">Hair Color</span>
              <div class="flex items-center gap-2 flex-wrap">
                <input
                  type="color"
                  :value="toHex(options.hairColor)"
                  @input="options.hairColor = stripHash(($event.target as HTMLInputElement).value)"
                  class="w-8 h-8 rounded cursor-pointer border border-base-300"
                />
                <div class="flex gap-1 flex-wrap">
                  <button
                    v-for="c in HAIR_COLORS"
                    :key="c"
                    class="w-6 h-6 rounded border border-base-300 hover:scale-110 transition-transform"
                    :class="{ 'ring-2 ring-primary ring-offset-1': options.hairColor === c }"
                    :style="{ backgroundColor: `#${c}` }"
                    @click="options.hairColor = c"
                    :title="`#${c}`"
                  />
                </div>
              </div>
            </div>
          </div>

          <!-- Face -->
          <div class="divider text-xs font-semibold uppercase tracking-wide opacity-50">Face</div>

          <div class="flex flex-col gap-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FormField
                v-model="options.eyebrows"
                label="Eyebrows"
                id="eyebrows"
                name="eyebrows"
                variant="select"
                :options="EYEBROW_OPTIONS"
              />
              <FormField
                v-model="options.eyes"
                label="Eyes"
                id="eyes"
                name="eyes"
                variant="select"
                :options="EYES_OPTIONS"
              />
            </div>

            <FormField
              v-model="options.mouth"
              label="Mouth"
              id="mouth"
              name="mouth"
              variant="select"
              :options="MOUTH_OPTIONS"
            />

            <FormField
              v-model="options.accessories"
              label="Accessories"
              id="accessories"
              name="accessories"
              variant="select"
              :options="ACCESSORIES_OPTIONS"
            />

            <!-- Accessories Color -->
            <div>
              <span class="label-text block mb-1.5">Accessories Color</span>
              <div class="flex items-center gap-2 flex-wrap">
                <input
                  type="color"
                  :value="toHex(options.accessoriesColor)"
                  @input="options.accessoriesColor = stripHash(($event.target as HTMLInputElement).value)"
                  class="w-8 h-8 rounded cursor-pointer border border-base-300"
                />
                <div class="flex gap-1 flex-wrap">
                  <button
                    v-for="c in CLOTHES_COLORS"
                    :key="c"
                    class="w-6 h-6 rounded border border-base-300 hover:scale-110 transition-transform"
                    :class="{ 'ring-2 ring-primary ring-offset-1': options.accessoriesColor === c }"
                    :style="{ backgroundColor: `#${c}` }"
                    @click="options.accessoriesColor = c"
                    :title="`#${c}`"
                  />
                </div>
              </div>
            </div>

            <FormField
              v-model="options.facialHair"
              label="Facial Hair"
              id="facialHair"
              name="facialHair"
              variant="select"
              :options="FACIAL_HAIR_OPTIONS"
            />

            <!-- Facial Hair Color -->
            <div>
              <span class="label-text block mb-1.5">Facial Hair Color</span>
              <div class="flex items-center gap-2 flex-wrap">
                <input
                  type="color"
                  :value="toHex(options.facialHairColor)"
                  @input="options.facialHairColor = stripHash(($event.target as HTMLInputElement).value)"
                  class="w-8 h-8 rounded cursor-pointer border border-base-300"
                />
                <div class="flex gap-1 flex-wrap">
                  <button
                    v-for="c in FACIAL_HAIR_COLORS"
                    :key="c"
                    class="w-6 h-6 rounded border border-base-300 hover:scale-110 transition-transform"
                    :class="{ 'ring-2 ring-primary ring-offset-1': options.facialHairColor === c }"
                    :style="{ backgroundColor: `#${c}` }"
                    @click="options.facialHairColor = c"
                    :title="`#${c}`"
                  />
                </div>
              </div>
            </div>
          </div>

          <!-- Actions -->
          <div v-if="!hideActions" class="card-actions justify-end mt-4 pt-4 border-t border-base-300">
            <button
              type="button"
              class="btn btn-primary"
              :disabled="saving"
              @click="saveAvatar"
            >
              <span v-if="saving" class="loading loading-spinner loading-sm"></span>
              Save Avatar
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
