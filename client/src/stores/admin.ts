import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as adminApi from '../api/admin';
import type { AdminUser, ListUsersParams, PaginatedUsers } from '../api/admin';
export const useAdminStore = defineStore('admin', () => {
  const users = ref<AdminUser[]>([]);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);

  async function getUser(id: number) {
    return adminApi.getUser(id);
  }

  async function createUser(payload: {
    email: string;
    password: string;
    displayName?: string | null;
    role?: string;
    avatarOptions?: Record<string, unknown> | null;
  }) {
    const user = await adminApi.createUser(payload);
    await fetchUsers();
    return user;
  }

  async function updateUser(id: number, payload: {
    email?: string;
    displayName?: string | null;
    role?: string;
    avatarOptions?: Record<string, unknown> | null;
  }) {
    const updated = await adminApi.updateUser(id, payload);
    const idx = users.value.findIndex((u) => u.id === id);
    if (idx !== -1) users.value[idx] = updated;
    return updated;
  }

  async function fetchUsers(params?: ListUsersParams) {
    loading.value = true;
    try {
      const result: PaginatedUsers = await adminApi.listUsers({
        ...params,
      });
      users.value = result.items;
      meta.value = result.meta;
    } finally {
      loading.value = false;
    }
  }

  async function deleteUser(id: number) {
    await adminApi.deleteUser(id);
    users.value = users.value.filter((u) => u.id !== id);
    // Refresh if page is now empty
    if (users.value.length === 0 && meta.value.page > 1) {
      await fetchUsers({ page: meta.value.page - 1 });
    } else if (users.value.length === 0) {
      await fetchUsers({ page: 1 });
    }
  }

  return {
    users,
    meta,
    loading,
    fetchUsers,
    getUser,
    createUser,
    updateUser,
    deleteUser,
  };
});
