<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { useAuthStore } from '../stores/auth';
import { usePlaySessionsStore } from '../stores/play-sessions';
import { storeToRefs } from 'pinia';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import AvatarPicker from '../components/AvatarPicker.vue';
import { useThemeStore } from '../stores/theme';
import type { ThemeMode } from '../stores/theme';
import { Icon } from '@iconify/vue';
import {
  getCloudProfile, getDiscordLoginUrl, getDiscordStatus, linkCloudProfile, saveCloudProfile,
  unlinkDiscord, type CloudProfile,
} from '../api/auth';

const theme = useThemeStore();
const sessionsStore = usePlaySessionsStore();
const { allSessions } = storeToRefs(sessionsStore);

const themeOptions: { mode: ThemeMode; label: string; icon: string }[] = [
  { mode: 'light', label: 'Light', icon: 'mdi:white-balance-sunny' },
  { mode: 'dark', label: 'Dark', icon: 'mdi:moon-waning-crescent' },
  { mode: 'system', label: 'System', icon: 'mdi:brightness-auto' },
];

const auth = useAuthStore();
const { user } = storeToRefs(auth);

// Theme preference
const themeSuccess = ref('');
const themeSubmitting = ref(false);

// Profile form
const email = ref('');
const displayName = ref('');
const profileError = ref('');
const profileSuccess = ref('');
const profileSubmitting = ref(false);
const cloudProfile = ref<CloudProfile | null>(null);
const cloudUsername = ref('');
const cloudDisplayName = ref('');
const cloudEmail = ref('');
const cloudCode = ref('');
const cloudError = ref('');
const cloudSubmitting = ref(false);
const cloudReady = ref(false);
let cloudRequest = 0;

function showCloudProfile(profile: CloudProfile | null, resetDraft = false) {
  const old = cloudProfile.value;
  if (resetDraft || cloudUsername.value === (old?.pendingUsername ?? old?.username ?? '')) {
    cloudUsername.value = profile?.pendingUsername ?? profile?.username ?? '';
  }
  if (resetDraft || cloudDisplayName.value === (old?.displayName ?? '')) {
    cloudDisplayName.value = profile?.displayName ?? '';
  }
  if (resetDraft || cloudEmail.value === (old?.email ?? '')) {
    cloudEmail.value = profile?.email ?? '';
  }
  cloudProfile.value = profile;
  if (profile && user.value) {
    user.value.displayName = profile.displayName;
    user.value.email = profile.email || null;
    if (JSON.stringify(user.value.avatarOptions) !== JSON.stringify(profile.avatarOptions) && profile.avatarOptions !== undefined) {
      user.value.avatarOptions = profile.avatarOptions;
    }
    if (profile.themeMode && profile.themeMode !== user.value.themeMode) {
      user.value.themeMode = profile.themeMode;
      theme.initFromUser(profile.themeMode);
    }
  }
}

async function refreshCloudProfile() {
  const request = ++cloudRequest;
  try {
    const profile = await getCloudProfile();
    if (request !== cloudRequest || cloudSubmitting.value) return;
    showCloudProfile(profile);
    cloudReady.value = true;
  } catch {
    // Keep the current draft and retry on the next refresh.
  }
}

async function submitCloudProfile() {
  cloudSubmitting.value = true;
  cloudError.value = '';
  try {
    if (!cloudProfile.value) {
      const result = await linkCloudProfile(cloudCode.value.trim());
      user.value = result.user;
      cloudCode.value = '';
      showCloudProfile(result.profile, true);
    } else {
      const profile = cloudProfile.value;
      const fields = {
        ...(cloudUsername.value !== (profile.pendingUsername ?? profile.username) ? { username: cloudUsername.value } : {}),
        ...(cloudDisplayName.value !== profile.displayName ? { displayName: cloudDisplayName.value } : {}),
        ...(cloudEmail.value !== profile.email ? { email: cloudEmail.value } : {}),
      };
      if (Object.keys(fields).length) showCloudProfile(await saveCloudProfile(fields), true);
    }
  } catch (err: any) {
    cloudError.value = err?.response?.data?.message || 'Could not save Cloud account settings';
  } finally {
    cloudSubmitting.value = false;
    void refreshCloudProfile();
  }
}

// Password form
const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const passwordError = ref('');
const passwordSuccess = ref('');
const passwordSubmitting = ref(false);

// Discord
const discordLinked = ref(false);
const discordError = ref('');
const discordUnlinking = ref(false);
const discordLoginUrl = getDiscordLoginUrl();

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;

const myActiveSessions = computed(() =>
  allSessions.value.filter((s) => s.userId === user.value?.id && !s.endedAt),
);

function formatDuration(startedAt: string): string {
  const seconds = Math.floor((now.value - new Date(startedAt).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

onMounted(async () => {
  if (user.value) {
    email.value = user.value.email ?? '';
    displayName.value = user.value.displayName || '';
  }
  void refreshCloudProfile();
  timer = setInterval(() => {
    now.value = Date.now();
    if (!cloudReady.value || cloudProfile.value || auth.cloudEnabled) void refreshCloudProfile();
  }, 10000);
  await sessionsStore.fetchAllSessions({ mode: 'active' });
  try {
    await auth.loadConfig();
    if (auth.discordEnabled) {
      discordLinked.value = await getDiscordStatus();
    }
  } catch {
    discordError.value = 'Failed to load Discord settings. Please refresh to try again.';
  }
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});

async function saveTheme() {
  themeSuccess.value = '';
  themeSubmitting.value = true;
  try {
    await auth.updateProfile({ themeMode: theme.mode });
    themeSuccess.value = 'Theme preference saved';
  } catch (err: any) {
    // Revert on error
    theme.initFromUser(user.value?.themeMode);
    profileError.value = err?.response?.data?.message || 'Failed to save theme preference';
  } finally {
    themeSubmitting.value = false;
  }
}

async function submitProfile() {
  profileError.value = '';
  profileSuccess.value = '';
  profileSubmitting.value = true;
  try {
    await auth.updateProfile({
      email: email.value,
      ...(cloudProfile.value ? {} : { displayName: displayName.value || null }),
    });
    profileSuccess.value = 'Profile updated successfully';
  } catch (err: any) {
    profileError.value = err?.response?.data?.message || 'Failed to update profile';
  } finally {
    profileSubmitting.value = false;
  }
}

async function handleUnlinkDiscord() {
  discordError.value = '';
  discordUnlinking.value = true;
  try {
    await unlinkDiscord();
    discordLinked.value = false;
  } catch (err: any) {
    discordError.value = err?.response?.data?.message || 'Failed to unlink Discord';
  } finally {
    discordUnlinking.value = false;
  }
}

async function submitPassword() {
  passwordError.value = '';
  passwordSuccess.value = '';

  if (newPassword.value !== confirmPassword.value) {
    passwordError.value = 'New passwords do not match';
    return;
  }

  passwordSubmitting.value = true;
  try {
    await auth.updatePassword({
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    });
    passwordSuccess.value = cloudProfile.value
      ? 'Password changed on this LAN. It will sync to Cloud when available.'
      : 'Password changed successfully';
    if (cloudProfile.value) void refreshCloudProfile();
    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
  } catch (err: any) {
    passwordError.value = err?.response?.data?.message || 'Failed to change password';
  } finally {
    passwordSubmitting.value = false;
  }
}
</script>

<template>
  <PageLayout>
    <template #title>Account Settings</template>

    <div class="flex flex-col gap-6 max-w-4xl mx-auto">
      <!-- Currently Playing -->
      <div v-if="myActiveSessions.length > 0" class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Currently Playing</h2>
          <div class="space-y-2 mt-2">
            <div
              v-for="session in myActiveSessions"
              :key="session.id"
              class="flex items-center justify-between bg-base-200 rounded-lg px-4 py-2"
            >
              <div class="flex items-center gap-2">
                <router-link :to="`/games/${session.gameId}`" class="text-sm font-medium link link-hover">
                  {{ session.gameName }}
                </router-link>
              </div>
              <span class="text-xs opacity-60">{{ formatDuration(session.startedAt) }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Profile Section -->
      <div v-if="cloudReady && !cloudProfile" class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Profile</h2>

          <div v-if="profileError" class="alert alert-error text-sm py-2">{{ profileError }}</div>
          <div v-if="profileSuccess" class="alert alert-success text-sm py-2">{{ profileSuccess }}</div>

          <form @submit.prevent="submitProfile" class="flex flex-col gap-3 mt-2">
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
              v-model="displayName"
              label="Display Name"
              id="displayName"
              name="displayName"
              type="text"
              autocomplete="name"
            />

            <div class="card-actions justify-end mt-2">
              <button type="submit" class="btn btn-primary" :disabled="profileSubmitting">
                <span v-if="profileSubmitting" class="loading loading-spinner loading-sm"></span>
                Save Profile
              </button>
            </div>
          </form>
        </div>
      </div>

      <div v-if="cloudReady && (cloudProfile || auth.cloudEnabled)" class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Cloud account</h2>
          <p v-if="cloudError" class="alert alert-error text-sm">{{ cloudError }}</p>
          <p v-if="cloudProfile?.conflicts.length" class="alert alert-warning text-sm">
            Cloud did not accept the offline change to {{ cloudProfile.conflicts.join(', ') }}. The Cloud values are active.
          </p>
          <p v-if="cloudProfile?.pendingUsername" role="status" class="text-sm">
            Still sign in as {{ cloudProfile.username }} until Cloud confirms {{ cloudProfile.pendingUsername }}.
          </p>
          <p v-else-if="cloudProfile?.pending" role="status" class="text-sm">Changes are waiting to sync to Cloud.</p>
          <form class="flex flex-col gap-3" @submit.prevent="submitCloudProfile">
            <template v-if="cloudProfile">
              <FormField v-model="cloudUsername" label="Username" id="cloud-username" autocomplete="username" required />
              <FormField v-model="cloudDisplayName" label="Display name" id="cloud-display-name" autocomplete="name" required />
              <FormField v-model="cloudEmail" label="Email" id="cloud-email" type="email" autocomplete="email" />
            </template>
            <template v-else>
              <p class="text-sm">Generate a link code on Cloud while online. Link before signing in here with your Cloud username to keep this LAN account and its history.</p>
              <FormField v-model="cloudCode" label="Cloud link code" id="cloud-code" type="password" autocomplete="off" required />
            </template>
            <div class="card-actions justify-end">
              <button class="btn btn-primary" type="submit" :disabled="cloudSubmitting">
                {{ cloudProfile ? 'Save shared profile' : 'Link Cloud account' }}
              </button>
            </div>
          </form>
        </div>
      </div>

      <!-- Theme Section -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Appearance</h2>

          <div v-if="themeSuccess" class="alert alert-success text-sm py-2">{{ themeSuccess }}</div>

          <form @submit.prevent="saveTheme" class="flex flex-col gap-3 mt-2">
            <div class="flex gap-2">
              <label
                v-for="opt in themeOptions"
                :key="opt.mode"
                class="btn flex-1 gap-2"
                :class="theme.mode === opt.mode ? 'btn-primary' : 'btn-outline'"
              >
                <input
                  type="radio"
                  name="themeMode"
                  :value="opt.mode"
                  class="hidden"
                  :checked="theme.mode === opt.mode"
                  @change="theme.setMode(opt.mode)"
                />
                <Icon :icon="opt.icon" class="w-5 h-5" />
                {{ opt.label }}
              </label>
            </div>
            <div class="card-actions justify-end mt-2">
              <button type="submit" class="btn btn-primary" :disabled="themeSubmitting">
                <span v-if="themeSubmitting" class="loading loading-spinner loading-sm"></span>
                Save Preference
              </button>
            </div>
          </form>
        </div>
      </div>

      <!-- Discord Connection -->
      <div v-if="discordError" class="alert alert-error text-sm py-2">{{ discordError }}</div>
      <div v-if="auth.discordEnabled" class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Discord</h2>

          <div v-if="discordLinked" class="flex items-center gap-3 mt-2">
            <span class="text-sm opacity-80">Discord account linked</span>
            <button class="btn btn-sm btn-outline btn-error" :disabled="discordUnlinking" @click="handleUnlinkDiscord">
              <span v-if="discordUnlinking" class="loading loading-spinner loading-sm"></span>
              Disconnect
            </button>
          </div>
          <div v-else class="mt-2">
            <a :href="discordLoginUrl" class="btn btn-outline">
              <Icon icon="mdi:discord" class="w-5 h-5" />
              Connect Discord
            </a>
          </div>
        </div>
      </div>

      <!-- Avatar Section -->
      <AvatarPicker />

      <!-- Password Section -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Change Password</h2>

          <div v-if="passwordError" class="alert alert-error text-sm py-2">{{ passwordError }}</div>
          <div v-if="passwordSuccess" class="alert alert-success text-sm py-2">{{ passwordSuccess }}</div>

          <form @submit.prevent="submitPassword" class="flex flex-col gap-3 mt-2">
            <FormField
              v-model="currentPassword"
              label="Current Password"
              id="currentPassword"
               name="currentPassword"
               type="password"
               autocomplete="current-password"
             />
             <p v-if="cloudProfile" class="text-sm opacity-70">This changes your shared Cloud password.</p>
             <p v-else class="text-sm opacity-70">Leave the current password blank only if you have never set one.</p>

            <FormField
              v-model="newPassword"
              label="New Password"
              id="newPassword"
              name="newPassword"
              type="password"
              autocomplete="new-password"
              required
            />

            <FormField
              v-model="confirmPassword"
              label="Confirm New Password"
              id="confirmPassword"
              name="confirmPassword"
              type="password"
              autocomplete="new-password"
              required
            />

            <div class="card-actions justify-end mt-2">
              <button type="submit" class="btn btn-primary" :disabled="passwordSubmitting">
                <span v-if="passwordSubmitting" class="loading loading-spinner loading-sm"></span>
                Change Password
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
