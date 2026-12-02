<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { Icon } from '@iconify/vue';
import FormField from '../components/FormField.vue';
import PageLayout from '../components/PageLayout.vue';
import AvatarPicker from '../components/AvatarPicker.vue';
import { getDiscordLoginUrl } from '../api/auth';
import { api } from '../api/axios';

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();

const isRegister = ref(false);
const email = ref('');
const username = ref('');
const password = ref('');
const displayName = ref('');
const avatarOptions = ref<Record<string, unknown> | undefined>(undefined);
const error = ref('');
const configError = ref('');
const submitting = ref(false);
const configLoaded = ref(false);
const desktop = computed(() => {
  const value = route.query.desktop;
  return typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value) ? value : null;
});
const desktopApprovalUrl = computed(() => desktop.value
  ? api.getUri({ url: `/auth/desktop/browser/${desktop.value}` })
  : null);
const localScreen = computed(() => route.name === 'login-local' || route.query.local === '1');
const cloudConfigured = computed(() => Boolean(auth.cloudSignupUrl));
const showCloudScreen = computed(() => configLoaded.value && cloudConfigured.value && !localScreen.value);
const showLocalForm = computed(() => localScreen.value || (configLoaded.value && !cloudConfigured.value));
const cloudHandoffFailed = computed(() => route.query.cloud_error === '1');
const showCloudPassword = computed(() => showCloudScreen.value && auth.cloudEnabled &&
  (!auth.cloudSignInUrl || cloudHandoffFailed.value || Boolean(username.value || password.value)));
const discordLoginUrl = computed(() => getDiscordLoginUrl());
const cloudSignInUrl = computed(() => {
  if (!auth.cloudSignInUrl || !desktop.value) return auth.cloudSignInUrl;
  const url = new URL(auth.cloudSignInUrl, window.location.origin);
  url.searchParams.set('desktop', desktop.value);
  return url.href;
});
let configTimer: ReturnType<typeof setInterval>;
let loadingConfig = false;

async function refreshSignInOptions(initial = false) {
  if (loadingConfig) return;
  loadingConfig = true;
  try {
    await auth.loadConfig({ background: !initial });
    configLoaded.value = true;
    configError.value = '';
  } catch {
    if (initial) configError.value = 'Failed to load sign-in options. Please refresh to try again.';
  } finally {
    loadingConfig = false;
  }
}

onMounted(() => {
  void refreshSignInOptions(true);
  configTimer = setInterval(() => {
    if (auth.cloudEnabled) void refreshSignInOptions();
  }, 5000);
});
onUnmounted(() => clearInterval(configTimer));

watch(localScreen, () => {
  username.value = '';
  password.value = '';
  error.value = '';
});

async function submit(event: SubmitEvent) {
  error.value = '';
  submitting.value = true;
  const usingCloudPassword = showCloudPassword.value;
  try {
    if (isRegister.value) {
      await auth.register(
        email.value,
        password.value,
        displayName.value || undefined,
        avatarOptions.value,
      );
    } else if (usingCloudPassword) {
      // Password managers can fill the fields without firing an input event.
      const fields = new FormData(event.currentTarget as HTMLFormElement);
      await auth.loginWithCloud(String(fields.get('username') ?? ''), String(fields.get('password') ?? ''));
      if (!desktopApprovalUrl.value && await auth.shareCloudSession()) return;
    } else {
      await auth.login(email.value, password.value);
    }
    if (desktopApprovalUrl.value) window.location.assign(desktopApprovalUrl.value);
    else router.push('/');
  } catch (err: any) {
    error.value = usingCloudPassword && err?.response?.status === 401
      ? 'Could not sign in with your Cloud account. If this keeps happening, contact your LAN administrator.'
      : err?.response?.data?.message || 'Something went wrong';
  } finally {
    submitting.value = false;
  }
}

</script>

<template>
  <PageLayout :loading="!configLoaded && !configError && !localScreen">
    <template #title>{{ isRegister ? 'Register' : localScreen ? 'Local sign-in' : 'Login' }}</template>

    <!-- Login: centered narrow card -->
    <div v-if="!isRegister" class="flex justify-center">
      <div class="card bg-base-100 shadow-md w-96">
        <div class="card-body">
          <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>
          <div v-else-if="configError && !localScreen" class="alert alert-error text-sm py-2">{{ configError }}</div>

          <a v-if="desktopApprovalUrl && auth.user" :href="desktopApprovalUrl" class="btn btn-primary">Review desktop sign-in</a>
          <template v-if="showCloudScreen">
            <p v-if="cloudHandoffFailed && !error" class="alert alert-warning text-sm py-2">Online Cloud sign-in could not finish.</p>
            <a v-if="cloudSignInUrl" :href="cloudSignInUrl" class="btn btn-primary">Continue with Cloud</a>
            <div v-if="auth.cloudSignInUrl && showCloudPassword" class="divider my-2">Or use your Cloud password</div>
            <p v-if="!auth.cloudSignInUrl && !showCloudPassword" class="text-sm">Cloud sign-in is unavailable.</p>
            <RouterLink v-if="desktop" :to="{ name: 'login-local', query: { desktop } }" class="link text-sm">Use an existing LAN account</RouterLink>
          </template>

          <form v-if="showLocalForm || showCloudPassword" :key="showCloudPassword ? 'cloud' : 'local'"
            @submit.prevent="submit" class="flex flex-col gap-3">
            <FormField
              v-if="showCloudPassword"
              v-model="username"
              label="Cloud username"
              id="username"
              name="username"
              type="text"
              autocomplete="username"
              required
            />
            <FormField
              v-else
              v-model="email"
              label="Email"
              id="email"
              name="email"
              type="email"
              autocomplete="email"
              required
            />

            <FormField
              v-model="password"
              label="Password"
              id="password"
              name="password"
              type="password"
              autocomplete="current-password"
              required
            />

            <button type="submit" class="btn btn-primary mt-2" :disabled="submitting">
              <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
              {{ showCloudPassword ? 'Sign in with Cloud password' : 'Login' }}
            </button>
          </form>

          <template v-if="showLocalForm && auth.discordEnabled && !desktop">
            <div class="divider my-2">OR</div>

            <a :href="discordLoginUrl" class="btn btn-outline w-full">
              <Icon icon="mdi:discord" class="w-5 h-5" />
              Login with Discord
            </a>
          </template>

          <div v-if="showCloudScreen || (configLoaded && !cloudConfigured)" class="text-center mt-2">
            <a v-if="showCloudScreen" :href="auth.cloudSignupUrl" class="link link-hover text-sm">Create a Cloud account</a>
            <button v-else type="button" class="link link-hover text-sm" @click="isRegister = true">
              Need an account? Register
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Register: same layout as create/edit user pages -->
    <div v-else class="flex flex-col gap-6 max-w-4xl mx-auto">
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Account Details</h2>

          <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>

          <form @submit.prevent="submit" class="flex flex-col gap-3 mt-2">
            <FormField
              v-model="email"
              label="Email"
              id="email"
              name="email"
              type="email"
              autocomplete="email"
              required
            />

            <FormField
              v-model="password"
              label="Password"
              id="password"
              name="password"
              type="password"
              autocomplete="new-password"
              required
            />

            <FormField
              v-model="displayName"
              label="Display Name"
              id="displayName"
              name="displayName"
              type="text"
              autocomplete="name"
            />

            <div class="card-actions justify-end mt-2">
              <button type="submit" class="btn btn-primary" :disabled="submitting">
                <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
                Register
              </button>
            </div>
          </form>

          <div class="text-center mt-2">
            <button class="link link-hover text-sm" @click="isRegister = false">
              Already have an account? Login
            </button>
          </div>
        </div>
      </div>

      <AvatarPicker :self="false" hide-actions @update:options="avatarOptions = $event" />
    </div>
  </PageLayout>
</template>
