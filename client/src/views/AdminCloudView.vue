<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { isAxiosError } from 'axios';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import { getCloudSettings, saveCloudSettings, pushCloudCatalog, type CloudCounts, type CloudSettings } from '../api/admin';

const settings = ref<CloudSettings>();
const url = ref('');
const token = ref('');
const removeToken = ref(false);
const counts = ref<CloudCounts>();
const unavailableArtwork = ref(0);
const cloudDiscordPublished = ref(false);
const loading = ref(true);
const saving = ref(false);
const pushing = ref(false);
const error = ref('');
const saved = ref(false);
const fieldErrors = ref<{ url?: string[]; token?: string[] }>({});
const dirty = computed(() => url.value.trim() !== (settings.value?.url ?? '') || !!token.value.trim() || removeToken.value);

function errorMessage(cause: unknown, fallback: string) {
  return isAxiosError<{ message?: string }>(cause) ? cause.response?.data?.message ?? fallback : fallback;
}

function applySettings(value: CloudSettings) {
  settings.value = value;
  url.value = value.url ?? '';
  token.value = '';
  removeToken.value = false;
}

onMounted(async () => {
  try {
    applySettings(await getCloudSettings());
  } catch (cause) {
    error.value = errorMessage(cause, 'Could not load Cloud settings.');
  } finally {
    loading.value = false;
  }
});

async function save() {
  if (saving.value || pushing.value || !dirty.value) return;
  saving.value = true;
  error.value = '';
  saved.value = false;
  fieldErrors.value = {};
  counts.value = undefined;
  try {
    applySettings(await saveCloudSettings({
      url: url.value.trim() || null,
      token: removeToken.value ? null : token.value.trim() || undefined,
    }));
    saved.value = true;
  } catch (cause) {
    error.value = errorMessage(cause, 'Could not save Cloud settings.');
    if (isAxiosError<{ details?: typeof fieldErrors.value }>(cause)) {
      fieldErrors.value = cause.response?.data?.details ?? {};
    }
  } finally {
    saving.value = false;
  }
}

async function push() {
  if (!settings.value?.configured || pushing.value || saving.value || dirty.value) return;
  counts.value = undefined;
  error.value = '';
  saved.value = false;
  pushing.value = true;
  try {
    const result = await pushCloudCatalog();
    counts.value = result.counts;
    unavailableArtwork.value = result.unavailableArtwork ?? 0;
    cloudDiscordPublished.value = result.cloudDiscordPublished === true;
  } catch (cause) {
    error.value = errorMessage(cause, 'Could not confirm the Cloud push.');
  } finally {
    pushing.value = false;
  }
}
</script>

<template>
  <PageLayout title="Cloud" subtitle="Manage catalog publishing and check shared account sync." :loading="loading">
    <div class="flex max-w-2xl flex-col gap-4">
      <div v-if="error" role="alert" class="alert alert-error">{{ error }}</div>
      <div v-if="saved && !dirty" role="status" class="alert alert-success">Cloud settings saved.</div>

      <template v-if="settings">
        <section class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title">Cloud sign-in</h2>
            <template v-if="settings.signIn.enabled">
              <p>{{ settings.signIn.cachedAccounts }} synced accounts can sign in without internet.</p>
              <p v-if="settings.signIn.lastSyncAt" class="text-sm">
                Last sync: {{ new Date(settings.signIn.lastSyncAt).toLocaleString() }}
              </p>
              <p v-else class="text-sm">No sync completed since this LAN server started.</p>
              <p class="text-sm">Cloud administrators manage which accounts have access to this LAN.</p>
            </template>
            <p v-else class="text-sm">Disabled. Pair this LAN in Cloud and set its identity connection in the server environment.</p>
          </div>
        </section>

        <section class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title">Connection</h2>
            <form @submit.prevent="save">
              <fieldset class="flex min-w-0 flex-col gap-3" :disabled="saving || pushing">
                <FormField
                  id="cloud-url"
                  v-model="url"
                  type="url"
                  label="Cloud URL"
                  placeholder="https://cloud.example.com"
                  :error="fieldErrors.url?.[0]"
                />
                <FormField
                  v-if="!removeToken"
                  id="cloud-token"
                  v-model="token"
                  type="password"
                  label="Push token"
                  autocomplete="new-password"
                  :placeholder="settings.hasToken ? 'Token saved' : 'Enter the token from your Cloud app'"
                  :error="fieldErrors.token?.[0]"
                />
                <label v-if="settings.hasToken" class="flex cursor-pointer items-center gap-2">
                  <input v-model="removeToken" type="checkbox" class="checkbox checkbox-sm" />
                  <span>Remove saved token</span>
                </label>
                <p class="text-sm opacity-70">
                  The token must match the one configured on Cloud. If you change the URL, enter a new token.
                </p>
                <div class="card-actions">
                  <button type="submit" class="btn btn-primary" :disabled="!dirty">
                    {{ saving ? 'Saving…' : 'Save connection' }}
                  </button>
                </div>
              </fieldset>
            </form>
          </div>
        </section>

        <section class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title">Catalog push</h2>
            <p>
              Push names and descriptions for published games, their servers, events, and activities.
              Game artwork is shared with linked servers. The LAN logo updates the Cloud website.
              Each push replaces the previous Cloud catalog.
            </p>
            <p v-if="dirty" class="text-sm opacity-70">Save your connection changes before pushing.</p>
            <p v-else-if="!settings.configured" class="text-sm opacity-70">Save a Cloud URL and token to enable pushes.</p>
            <div class="card-actions">
              <button
                type="button"
                class="btn btn-primary"
                :disabled="!settings.configured || pushing || saving || dirty"
                @click="push"
              >
                {{ pushing ? 'Pushing…' : 'Push to Cloud' }}
              </button>
            </div>
          </div>
        </section>
      </template>

      <div v-if="counts" role="status" class="alert alert-success">
        <div>
          Push complete: {{ counts.games }} games, {{ counts.servers }} servers,
          {{ counts.events }} events, {{ counts.activities }} activities.
          <p v-if="unavailableArtwork">Artwork could not be loaded for {{ unavailableArtwork }} game(s).</p>
          <p v-if="cloudDiscordPublished">Cloud Discord settings published.</p>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
