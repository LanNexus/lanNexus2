import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as authApi from '../api/auth';
import type { AuthUser } from '../api/auth';

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const loading = ref(false);

  async function loadUser() {
    loading.value = true;
    try {
      user.value = await authApi.me();
    } catch {
      user.value = null;
    } finally {
      loading.value = false;
    }
  }

  async function login(email: string, password: string) {
    user.value = await authApi.login(email, password);
  }

  async function register(email: string, password: string, displayName?: string) {
    user.value = await authApi.register(email, password, displayName);
  }

  async function logout() {
    await authApi.logout();
    user.value = null;
  }

  return { user, loading, loadUser, login, register, logout };
});
