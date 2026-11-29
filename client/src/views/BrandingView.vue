<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { isAxiosError } from 'axios';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { getBranding, updateBranding, uploadBrandingLogo, removeBrandingLogo } from '../api/admin';
import PageLayout from '../components/PageLayout.vue';

const auth = useAuthStore();
const router = useRouter();
const logoUrl = ref<string | null>(null);
const signInName = ref('');
const slogan = ref('');
const description = ref('');
const file = ref<File | null>(null);
const input = ref<HTMLInputElement | null>(null);
const loading = ref(true);
const brandingLoaded = ref(false);
const saving = ref(false);
const error = ref('');
const message = ref('');

function showError(err: unknown) {
  error.value = isAxiosError<{ message: string }>(err)
    ? err.response?.data.message ?? err.message
    : 'Unable to update server branding. Please try again.';
}

onMounted(async () => {
  if (auth.user?.role !== 'admin') {
    await router.replace('/');
    return;
  }
  try {
    const branding = await getBranding();
    logoUrl.value = branding.logoUrl;
    signInName.value = branding.signInName ?? '';
    slogan.value = branding.slogan ?? '';
    description.value = branding.description ?? '';
    brandingLoaded.value = true;
  } catch (err) {
    showError(err);
  } finally {
    loading.value = false;
  }
});

async function saveDetails() {
  if (!brandingLoaded.value) return;
  saving.value = true;
  error.value = '';
  message.value = '';
  try {
    const branding = await updateBranding({
      signInName: signInName.value,
      slogan: slogan.value,
      description: description.value,
    });
    signInName.value = branding.signInName ?? '';
    slogan.value = branding.slogan ?? '';
    description.value = branding.description ?? '';
    message.value = 'Branding details saved.';
  } catch (err) {
    showError(err);
  } finally {
    saving.value = false;
  }
}

function selectFile(event: Event) {
  const target = event.target;
  if (target instanceof HTMLInputElement) file.value = target.files?.[0] ?? null;
  error.value = '';
  message.value = '';
}

async function save() {
  if (!file.value) return;
  if (file.value.size > 2 * 1024 * 1024) {
    error.value = 'Logo must be 2 MB or smaller.';
    return;
  }
  saving.value = true;
  error.value = '';
  message.value = '';
  try {
    logoUrl.value = (await uploadBrandingLogo(file.value)).logoUrl;
    file.value = null;
    if (input.value) input.value.value = '';
    message.value = 'Logo saved. New desktop sign-in pages will show your logo.';
  } catch (err) {
    showError(err);
  } finally {
    saving.value = false;
  }
}

async function remove() {
  saving.value = true;
  error.value = '';
  message.value = '';
  try {
    await removeBrandingLogo();
    logoUrl.value = null;
    message.value = 'Logo removed. Desktop sign-in pages will show the server name.';
  } catch (err) {
    showError(err);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <PageLayout title="Server Branding" :loading="loading">
    <div class="card bg-base-100 shadow-md max-w-xl">
      <div class="card-body">
        <h2 class="card-title">Branding details</h2>
        <div v-if="error" role="alert" class="alert alert-error">{{ error }}</div>
        <div v-if="message" role="status" class="alert alert-success">{{ message }}</div>
        <form class="flex flex-col gap-3 my-3" @submit.prevent="saveDetails">
          <label for="branding-name" class="font-medium">Server name</label>
          <input id="branding-name" v-model="signInName" type="text" maxlength="255"
            class="input input-bordered w-full" :disabled="saving || !brandingLoaded" aria-describedby="name-help" />
          <p id="name-help" class="text-sm opacity-70">
            Shown in UDP discovery, desktop connections, and Discord sign-in pages.
            Leave blank to use the configured SERVER_NAME.
          </p>
          <label for="branding-slogan" class="font-medium">Slogan</label>
          <input id="branding-slogan" v-model="slogan" type="text" maxlength="120"
            class="input input-bordered w-full" :disabled="saving || !brandingLoaded" aria-describedby="branding-text-help" />
          <label for="branding-description" class="font-medium">Description</label>
          <textarea id="branding-description" v-model="description" rows="4" maxlength="2000"
            class="textarea textarea-bordered w-full" :disabled="saving || !brandingLoaded" aria-describedby="branding-text-help"></textarea>
          <p id="branding-text-help" class="text-sm opacity-70">
            Shown on your homepage and on Cloud after the next catalog push. Leave blank to use the default copy.
          </p>
          <div class="card-actions justify-end">
            <button type="submit" class="btn btn-primary" :disabled="saving || !brandingLoaded">Save details</button>
          </div>
        </form>
        <h2 class="card-title">Server logo</h2>
        <p class="text-sm opacity-70">The logo replaces the server name in the desktop sign-in header.</p>
        <div v-if="logoUrl" class="rounded-box bg-base-200 p-6 flex justify-center my-3">
          <img :src="logoUrl" alt="Current server logo" class="max-h-24 max-w-full object-contain" />
        </div>
        <form class="flex flex-col gap-3 mt-3" @submit.prevent="save">
          <label for="branding-logo" class="font-medium">Upload logo</label>
          <input
            id="branding-logo" ref="input" type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg"
            class="file-input file-input-bordered w-full"
            :disabled="saving" aria-describedby="logo-help" @change="selectFile"
          />
          <p id="logo-help" class="text-sm opacity-70">PNG, JPEG, WebP, GIF, or SVG. Maximum 2 MB. SVGs are converted to PNG, must be self-contained, and cannot exceed 2048 by 2048 pixels.</p>
          <div class="card-actions justify-end">
            <button v-if="logoUrl" type="button" class="btn btn-outline" :disabled="saving" @click="remove">Remove logo</button>
            <button type="submit" class="btn btn-primary" :disabled="saving || !file">
              {{ saving ? 'Saving...' : 'Save logo' }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </PageLayout>
</template>
