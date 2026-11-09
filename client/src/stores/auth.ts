import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as authApi from '../api/auth';
import type { AuthUser } from '../api/auth';
import { useThemeStore } from './theme';

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const loading = ref(false);
  const discordEnabled = ref(false);

  async function loadConfig() {
    discordEnabled.value = false;
    const config = await authApi.getAuthConfig();
    discordEnabled.value = config.mode === 'discord';
  }

  async function loadUser() {
    loading.value = true;
    try {
      user.value = await authApi.me();
      useThemeStore().initFromUser(user.value?.themeMode);
    } catch {
      user.value = null;
    } finally {
      loading.value = false;
    }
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

  return { user, loading, discordEnabled, loadConfig, loadUser, login, register, logout, updateProfile, updatePassword };
});
