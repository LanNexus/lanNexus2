<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useReposStore } from '../stores/repos';
import { useAuthStore } from '../stores/auth';
import type { Repo, CreateRepoPayload } from '../api/repos';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';

const router = useRouter();
const route = useRoute();
const store = useReposStore();
const auth = useAuthStore();

const isEdit = computed(() => route.name === 'repo-edit');
const formError = ref('');
const loading = ref(false);
const saving = ref(false);

// The token is never returned by the API; the field always starts blank and the
// server keeps the stored token when the field is omitted from the payload.
const form = ref({
  name: '',
  baseUrl: '',
  authToken: '',
});
const hasSavedToken = ref(false);
const removeToken = ref(false);

const MAX_TOKEN_LENGTH = 512;
const tokenError = computed(() =>
  form.value.authToken.length > MAX_TOKEN_LENGTH
    ? `Upload token must be ${MAX_TOKEN_LENGTH} characters or fewer.`
    : undefined,
);

function applyRepo(repo: Repo) {
  form.value = { name: repo.name, baseUrl: repo.baseUrl, authToken: '' };
  hasSavedToken.value = repo.hasAuthToken;
  removeToken.value = false;
}

function parseRepoId(): number | null {
  const id = Number(route.params.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * Mirrors the server-side base URL rules: http(s) only, no credentials,
 * no query/hash, and no path beyond an optional trailing slash.
 */
function isValidBaseUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    if (url.search || url.hash) return false;
    // A path prefix is allowed so the repo can sit behind a reverse proxy.
    return true;
  } catch {
    return false;
  }
}

async function loadRepoForEdit() {
  const id = parseRepoId();
  if (id === null) {
    formError.value = 'Invalid repository id.';
    return;
  }
  loading.value = true;
  const repo = await store.fetchRepo(id);
  if (repo) {
    applyRepo(repo);
  } else {
    formError.value = 'Repository not found.';
  }
  loading.value = false;
}

async function save() {
  formError.value = '';

  const name = form.value.name.trim();
  const baseUrl = form.value.baseUrl.trim();

  if (!name) {
    formError.value = 'Name is required';
    return;
  }
  if (!baseUrl) {
    formError.value = 'Base URL is required';
    return;
  }
  if (!isValidBaseUrl(baseUrl)) {
    formError.value = 'Base URL must be an http(s) URL (no query, hash, or credentials)';
    return;
  }
  if (form.value.authToken.length > MAX_TOKEN_LENGTH) {
    formError.value = `Upload token must be ${MAX_TOKEN_LENGTH} characters or fewer.`;
    return;
  }

  const payload: CreateRepoPayload = { name, baseUrl };
  const token = form.value.authToken.trim();

  if (isEdit.value) {
    // Omit the field entirely to keep the stored token; null clears it. A
    // freshly typed token takes precedence over the remove checkbox.
    if (token) {
      payload.authToken = token;
    } else if (removeToken.value) {
      payload.authToken = null;
    }
  } else if (token) {
    payload.authToken = token;
  }

  saving.value = true;
  try {
    if (isEdit.value) {
      const id = parseRepoId();
      if (id === null) {
        formError.value = 'Invalid repository id.';
        return;
      }
      await store.updateRepo(id, payload);
    } else {
      await store.createRepo(payload);
    }
    router.push('/repos');
  } catch (e: any) {
    formError.value = e?.response?.data?.message || 'Failed to save repository. Please try again.';
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  if (auth.user?.role !== 'admin') {
    router.replace('/');
    return;
  }
  if (!isEdit.value) return;
  await loadRepoForEdit();
});

// Route reuse: navigating between repo edit routes does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId) return;
    formError.value = '';
    if (!isEdit.value) return;
    await loadRepoForEdit();
  },
);

// Navigating from an edit route to the create route reuses this component;
// clear the previous repository's values so the form starts empty.
watch(isEdit, (editing) => {
  if (!editing) {
    form.value = { name: '', baseUrl: '', authToken: '' };
    hasSavedToken.value = false;
    removeToken.value = false;
    formError.value = '';
  }
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>{{ isEdit ? 'Edit Repository' : 'New Repository' }}</template>

    <template #actions>
      <router-link to="/repos" class="btn btn-sm btn-ghost">Cancel</router-link>
    </template>

    <div v-if="formError" class="alert alert-error text-sm py-2 mb-4">
      {{ formError }}
    </div>

    <div class="card bg-base-100 shadow-md max-w-2xl">
      <div class="card-body space-y-4">
        <FormField
          v-model="form.name"
          label="Name"
          id="repo-name"
          name="name"
          placeholder="e.g. Basement LAN Repository"
          required
        />

        <div>
          <FormField
            v-model="form.baseUrl"
            label="Base URL"
            id="repo-base-url"
            name="baseUrl"
            type="url"
            placeholder="http://192.168.1.20:4000"
            required
          />
          <p class="text-xs opacity-60 mt-1">
            Base URL of another lanNexus2 repository API. No query, hash, or credentials.
          </p>
        </div>

        <div>
          <FormField
            v-model="form.authToken"
            label="Upload Token"
            id="repo-auth-token"
            name="authToken"
            type="password"
            autocomplete="off"
            placeholder="Optional"
            :error="tokenError"
          />
          <p class="text-xs opacity-60 mt-1">
            Stored server-side and used only when the server uploads or removes games on your
            behalf.<span v-if="isEdit"> Leave blank to keep the current token.</span>
          </p>
        </div>

        <label
          v-if="isEdit && hasSavedToken"
          class="label cursor-pointer justify-start gap-2 pt-1"
        >
          <input type="checkbox" class="checkbox" v-model="removeToken" />
          <span class="label-text">Remove saved token</span>
        </label>

        <div class="card-actions justify-end mt-4">
          <router-link to="/repos" class="btn btn-ghost">Cancel</router-link>
          <button class="btn btn-primary" :disabled="saving" @click="save">
            <span v-if="saving" class="loading loading-spinner loading-sm"></span>
            {{ isEdit ? 'Save Changes' : 'Create Repository' }}
          </button>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
