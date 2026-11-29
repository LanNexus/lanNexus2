import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as authApi from '../api/auth';
import type { AuthUser } from '../api/auth';
import { useThemeStore } from './theme';

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const loading = ref(false);
  /** True once the session has been resolved, so guards can tell "not loaded yet" from "logged out". */
  const loaded = ref(false);
  let loadRequest: Promise<void> | null = null;
  const discordEnabled = ref(false);

  async function loadConfig() {
    discordEnabled.value = false;
    const config = await authApi.getAuthConfig();
    discordEnabled.value = config.mode === 'discord';
  }

  function loadUser(): Promise<void> {
    if (loaded.value) return Promise.resolve();
    if (loadRequest) return loadRequest;
    loading.value = true;
    loadRequest = (async () => {
      try {
        user.value = await authApi.me();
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
  }

  async function register(
    email: string,
    password: string,
    displayName?: string,
    avatarOptions?: Record<string, unknown>,
  ) {
    user.value = await authApi.register(email, password, displayName, avatarOptions);
  }

  async function logout() {
    await authApi.logout();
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

  return { user, loading, loaded, discordEnabled, loadConfig, loadUser, login, register, logout, updateProfile, updatePassword, applyIntegrationStatus };
});
