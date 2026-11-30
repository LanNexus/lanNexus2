<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { isAxiosError } from 'axios';
import { useRouter } from 'vue-router';
import PageLayout from '../components/PageLayout.vue';
import { useAuthStore } from '../stores/auth';
import {
  getCloudSettings, getIntegrationSettings, updateIntegrationSettings,
  type IntegrationSettings, type UpdateIntegrationSettings,
} from '../api/admin';

const auth = useAuthStore();
const router = useRouter();
const settings = ref<IntegrationSettings | null>(null);
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const savedMessage = ref('');
const cloudCallback = ref('');
const gettingStarted = computed(() => settings.value?.setupCompleted === false);

const publicFields = ['discordClientId', 'discordRedirectUri', 'cloudDiscordClientId', 'igdbClientId'] as const;
const secretFlags = {
  discordClientSecret: 'hasDiscordClientSecret',
  cloudDiscordClientSecret: 'hasCloudDiscordClientSecret',
  steamGridDbApiKey: 'hasSteamGridDbApiKey',
  rawgApiKey: 'hasRawgApiKey',
  igdbClientSecret: 'hasIgdbClientSecret',
} as const;
type SecretKey = keyof typeof secretFlags;
const secretKeys = Object.keys(secretFlags) as SecretKey[];
const draft = reactive({
  discordClientId: '', discordClientSecret: '', discordRedirectUri: '',
  cloudDiscordClientId: '', cloudDiscordClientSecret: '',
  steamGridDbApiKey: '', rawgApiKey: '', igdbClientId: '', igdbClientSecret: '',
});
const remove = reactive<Record<SecretKey, boolean>>({
  discordClientSecret: false, cloudDiscordClientSecret: false, steamGridDbApiKey: false, rawgApiKey: false, igdbClientSecret: false,
});

const providers = [
  {
    name: 'Discord',
    description: 'Enables Discord sign-in for the web app and desktop client.',
    link: 'https://discord.com/developers/applications',
    linkText: 'Discord Developer Portal',
    steps: [
      'Create an application. Under General Information, copy the Application ID.',
      'In OAuth2, generate or reset the Client Secret. Add the callback URL shown below under Redirects.',
    ],
    fields: [{ key: 'discordClientId', label: 'Application ID' }, { key: 'discordRedirectUri', label: 'Callback URL' }],
    secret: 'discordClientSecret', secretLabel: 'Client Secret',
    configured: (value: IntegrationSettings) => value.discordConfigured,
  },
  {
    name: 'Cloud Discord',
    description: 'Lets players sign in to a linked Cloud account with Discord.',
    link: 'https://discord.com/developers/applications',
    linkText: 'Discord Developer Portal',
    steps: [
      'Enter the Application ID and Client Secret. Add the Cloud callback below under OAuth2 Redirects.',
      'Save changes, then select Push to Cloud under Admin > Cloud. To disable Cloud Discord, clear both credentials and push again.',
    ],
    fields: [{ key: 'cloudDiscordClientId', label: 'Application ID' }],
    secret: 'cloudDiscordClientSecret', secretLabel: 'Client Secret',
    configured: (value: IntegrationSettings) => value.cloudDiscordConfigured,
  },
  {
    name: 'SteamGridDB',
    description: 'Adds artwork search for covers, icons, logos, and banners.',
    link: 'https://www.steamgriddb.com/profile/preferences/api',
    linkText: 'SteamGridDB API preferences',
    steps: ['Sign in to SteamGridDB, generate an API key in your account preferences, and paste it below.'],
    fields: [],
    secret: 'steamGridDbApiKey', secretLabel: 'API Key',
    configured: (value: IntegrationSettings) => value.hasSteamGridDbApiKey,
  },
  {
    name: 'RAWG',
    description: 'Adds game metadata and search results to Game Finder.',
    link: 'https://rawg.io/apidocs',
    linkText: 'RAWG API sign-up and documentation',
    steps: ['Create or sign in to a RAWG account, request an API key, and paste the key below.'],
    fields: [],
    secret: 'rawgApiKey', secretLabel: 'API Key',
    configured: (value: IntegrationSettings) => value.hasRawgApiKey,
  },
  {
    name: 'IGDB',
    description: 'Adds another game metadata source using a Twitch developer application.',
    link: 'https://dev.twitch.tv/console/apps',
    linkText: 'Twitch Developer Console',
    steps: [
      'Register an application with Client Type set to Confidential. If Twitch asks for a redirect URL, use http://localhost; lanNexus does not use it for IGDB.',
      'Open Manage, copy the Client ID, then select New Secret and copy the Client Secret.',
    ],
    fields: [{ key: 'igdbClientId', label: 'Twitch Client ID' }],
    secret: 'igdbClientSecret', secretLabel: 'Twitch Client Secret',
    configured: (value: IntegrationSettings) => Boolean(value.igdbClientId && value.hasIgdbClientSecret),
  },
] as const;

function apply(value: IntegrationSettings) {
  settings.value = value;
  for (const key of publicFields) draft[key] = value[key] ?? '';
  for (const key of secretKeys) {
    draft[key] = '';
    remove[key] = false;
  }
  auth.applyIntegrationStatus(value.setupCompleted, value.discordConfigured);
}

function reportError(cause: unknown, fallback: string) {
  error.value = isAxiosError<{ message: string }>(cause) ? cause.response?.data.message ?? fallback : fallback;
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    apply(await getIntegrationSettings());
  } catch (cause) {
    reportError(cause, 'Could not load integration settings.');
  } finally {
    loading.value = false;
  }
}

async function save(skip = false) {
  if (!settings.value || saving.value) return;
  const completingSetup = gettingStarted.value;
  const changes: UpdateIntegrationSettings = {};
  if (!skip) {
    for (const key of publicFields) {
      const value = draft[key].trim() || null;
      if (value !== settings.value[key]) changes[key] = value;
    }
    for (const key of secretKeys) {
      if (remove[key]) changes[key] = null;
      else if (draft[key].trim()) changes[key] = draft[key].trim();
    }
  }
  saving.value = true;
  error.value = '';
  savedMessage.value = '';
  try {
    apply(await updateIntegrationSettings(changes));
    if (completingSetup) await router.replace({ name: 'home' });
    else savedMessage.value = 'Integration settings saved.';
  } catch (cause) {
    reportError(cause, 'Could not save integration settings.');
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  void load();
  void getCloudSettings().then(({ url }) => {
    if (url) cloudCallback.value = new URL('/api/identity/discord/callback', url).href;
  }).catch(() => undefined);
});
</script>

<template>
  <PageLayout :title="gettingStarted ? 'Set Up Integrations' : 'Integrations'" :loading="loading">
    <template #subtitle>Connect Discord sign-in, game metadata, and artwork providers.</template>

    <div v-if="error" class="alert alert-error mb-4" role="alert">
      <span>{{ error }}</span>
      <button v-if="!settings" class="btn btn-sm" type="button" @click="load">Retry</button>
    </div>
    <div v-if="savedMessage" class="alert alert-success mb-4" role="status">{{ savedMessage }}</div>

    <form v-if="settings" class="space-y-4" @submit.prevent="save()">
      <p v-if="gettingStarted" class="text-sm opacity-70">
        All integrations are optional. You can skip setup and return through Admin &gt; Integrations.
      </p>
      <fieldset v-for="provider in providers" :key="provider.name" class="card bg-base-100 shadow-md"
        :disabled="saving" :aria-label="provider.name">
        <div class="card-body gap-3">
          <div class="flex flex-wrap items-center gap-3">
            <h2 class="card-title">{{ provider.name }}</h2>
            <span class="badge" :class="provider.configured(settings) ? 'badge-success' : 'badge-ghost'">
              {{ provider.configured(settings) ? 'Configured' : 'Not configured' }}
            </span>
          </div>
          <p class="text-sm">{{ provider.description }}</p>
          <a :href="provider.link" target="_blank" rel="noopener noreferrer" class="link link-primary self-start">
            {{ provider.linkText }}
          </a>
          <ol class="list-decimal pl-5 text-sm opacity-80">
            <li v-for="step in provider.steps" :key="step">{{ step }}</li>
          </ol>
          <p v-if="provider.name === 'Cloud Discord'" class="text-sm opacity-70">
            Callback: <code v-if="cloudCallback" class="break-all">{{ cloudCallback }}</code>
            <RouterLink v-else :to="{ name: 'admin-cloud' }" class="link">Set the Cloud URL first</RouterLink>
          </p>
          <div v-for="field in provider.fields" :key="field.key" class="flex max-w-2xl flex-col gap-1">
            <label :for="field.key">{{ field.label }}</label>
            <input :id="field.key" v-model="draft[field.key]"
              :type="field.key === 'discordRedirectUri' ? 'url' : 'text'"
              :maxlength="field.key === 'discordRedirectUri' ? 2048 : 512"
              class="input input-bordered w-full" autocomplete="off" spellcheck="false"
              :placeholder="field.key === 'discordRedirectUri' ? settings.defaultDiscordRedirectUri : undefined" />
            <p v-if="field.key === 'discordRedirectUri'" class="text-sm opacity-70">
              Leave blank to use the default. Register exactly:
              <code class="break-all">{{ draft.discordRedirectUri.trim() || settings.defaultDiscordRedirectUri }}</code>
            </p>
            <p v-if="field.key === 'discordRedirectUri'" class="text-sm opacity-70">
              Use a URL the signing-in browser can reach. For web sign-in, keep the same hostname as the web app.
            </p>
          </div>
          <div class="flex max-w-2xl flex-col gap-1">
            <label :for="provider.secret">{{ provider.secretLabel }}</label>
            <input :id="provider.secret" v-model="draft[provider.secret]" type="password"
              class="input input-bordered w-full" maxlength="512" autocomplete="new-password"
              :disabled="remove[provider.secret]"
              :placeholder="settings[secretFlags[provider.secret]] ? 'Saved; leave blank to keep' : undefined" />
            <label v-if="settings[secretFlags[provider.secret]]" class="flex items-center gap-2 text-sm">
              <input v-model="remove[provider.secret]" type="checkbox" class="checkbox checkbox-sm" />
              Remove saved {{ provider.secretLabel.toLowerCase() }}
            </label>
          </div>
          <p v-if="provider.name === 'Discord' && settings.discordConfigured" class="text-sm opacity-70">
            Keep an administrator <router-link :to="{ name: 'accounts' }" class="link">account password</router-link>
            available before changing Discord sign-in.
          </p>
        </div>
      </fieldset>
      <div class="flex flex-wrap justify-end gap-2">
        <button v-if="gettingStarted" type="button" class="btn btn-ghost" :disabled="saving" @click="save(true)">
          Skip for now
        </button>
        <button type="submit" class="btn btn-primary" :disabled="saving">
          {{ saving ? 'Saving...' : gettingStarted ? 'Save and continue' : 'Save changes' }}
        </button>
      </div>
    </form>
  </PageLayout>
</template>
