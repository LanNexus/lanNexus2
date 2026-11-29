import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as authApi from '../api/auth';
import type { AuthUser } from '../api/auth';
import { useThemeStore } from './theme';

function getSessionStorage() {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

export const useAuthStore = defineStore('auth', () => {
  const skipCloudSignInKey = 'lannexus-signed-out';
  const pendingCloudShareKey = 'lannexus-cloud-share';
  const tabStorage = getSessionStorage();
  const user = ref<AuthUser | null>(null);
  const loading = ref(false);
  /** True once the session has been resolved, so guards can tell "not loaded yet" from "logged out". */
  const loaded = ref(false);
  let loadRequest: Promise<void> | null = null;
  const discordEnabled = ref(false);
  const cloudEnabled = ref(false);
  const cloudSignupUrl = ref<string>();
  const cloudSignInUrl = ref<string>();
  const cloudShareUrl = ref<string>();
  const cloudAutoSignInAllowed = ref(tabStorage?.getItem(skipCloudSignInKey) !== '1');

  async function loadConfig({ background = false } = {}) {
    if (!background) discordEnabled.value = false;
    const config = await authApi.getAuthConfig();
    discordEnabled.value = config.mode === 'discord';
    cloudEnabled.value = config.cloudEnabled === true;
    cloudSignupUrl.value = config.cloudSignupUrl;
    cloudSignInUrl.value = config.cloudSignInUrl;
    cloudShareUrl.value = config.cloudShareUrl;
  }

  function allowCloudAutoSignIn() {
    tabStorage?.removeItem(skipCloudSignInKey);
    cloudAutoSignInAllowed.value = true;
  }

  function tryCloudAutoSignIn() {
    if (user.value || !cloudAutoSignInAllowed.value || !cloudSignInUrl.value) return false;
    const target = new URL(cloudSignInUrl.value);
    if (target.origin !== window.location.origin) return false;
    target.searchParams.set('silent', '1');
    target.searchParams.set('landing', 'home');
    window.location.replace(target.href);
    return true;
  }

  function goToCloudSignIn() {
    if (!cloudSignInUrl.value) return false;
    window.location.replace(cloudSignInUrl.value);
    return true;
  }

  async function shareCloudSession() {
    if (tabStorage?.getItem(pendingCloudShareKey) !== '1') return false;
    if (!user.value) {
      tabStorage.removeItem(pendingCloudShareKey);
      return false;
    }
    try {
      await loadConfig();
    } catch {
      return false;
    }
    if (!cloudShareUrl.value || new URL(cloudShareUrl.value).origin !== window.location.origin) return false;
    tabStorage.removeItem(pendingCloudShareKey);
    window.location.replace(cloudShareUrl.value);
    return true;
  }

  function loadUser(): Promise<void> {
    if (loaded.value) return Promise.resolve();
    if (loadRequest) return loadRequest;
    loading.value = true;
    loadRequest = (async () => {
      try {
        user.value = await authApi.me();
        allowCloudAutoSignIn();
        useThemeStore().initFromUser(user.value?.themeMode);
      } catch {
        user.value = null;
      } finally {
        loading.value = false;
        loaded.value = true;
        loadRequest = null;
      }
    })();
    return loadRequest;
  }

  async function login(email: string, password: string) {
    user.value = await authApi.login(email, password);
    tabStorage?.removeItem(pendingCloudShareKey);
    allowCloudAutoSignIn();
  }

  async function loginWithCloud(username: string, password: string) {
    user.value = await authApi.cloudLogin(username, password);
    allowCloudAutoSignIn();
    tabStorage?.setItem(pendingCloudShareKey, '1');
  }

  async function register(
    email: string,
    password: string,
    displayName?: string,
    avatarOptions?: Record<string, unknown>,
  ) {
    user.value = await authApi.register(email, password, displayName, avatarOptions);
    tabStorage?.removeItem(pendingCloudShareKey);
    allowCloudAutoSignIn();
  }

  async function logout() {
    await authApi.logout();
    tabStorage?.setItem(skipCloudSignInKey, '1');
    tabStorage?.removeItem(pendingCloudShareKey);
    cloudAutoSignInAllowed.value = false;
    user.value = null;
  }

  async function updateProfile(payload: {
    email?: string;
    displayName?: string | null;
    avatarOptions?: Record<string, unknown> | null;
    themeMode?: 'light' | 'dark' | 'system';
  }) {
    user.value = await authApi.updateProfile(payload);
  }

  async function updatePassword(payload: { currentPassword: string; newPassword: string }) {
    await authApi.updatePassword(payload);
  }

  function applyIntegrationStatus(setupCompleted: boolean, discordConfigured: boolean) {
    if (user.value?.role !== 'admin') return;
    user.value.integrationSetupRequired = !setupCompleted;
    discordEnabled.value = discordConfigured;
  }

  return {
    user, loading, loaded, discordEnabled, cloudEnabled, cloudSignupUrl, cloudSignInUrl,
    loadConfig, loadUser, login, tryCloudAutoSignIn, goToCloudSignIn, shareCloudSession,
    loginWithCloud, register, logout, updateProfile, updatePassword, applyIntegrationStatus,
  };
});
