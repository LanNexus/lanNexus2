<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { isAxiosError } from 'axios';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import { useAdminStore } from '../stores/admin';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import UserCard from '../components/UserCard.vue';

const auth = useAuthStore();
const { user: currentUser } = storeToRefs(auth);
const store = useAdminStore();
const router = useRouter();

const error = ref('');
const authConfigLoaded = ref(false);

// Redirect non-admins
onMounted(() => {
  if (currentUser.value?.role !== 'admin') {
    router.replace('/');
    return;
  }
  fetchUsers();
  void auth.loadConfig().then(() => { authConfigLoaded.value = true; }).catch(() => undefined);
});

async function fetchUsers(page = store.meta.page) {
  error.value = '';
  try {
    await store.fetchUsers({ page });
  } catch (err) {
    error.value = isAxiosError<{ message: string }>(err)
      ? err.response?.data.message ?? err.message
      : 'Failed to load users. Please try again.';
  }
}

async function handleDelete(id: number, email: string) {
  error.value = '';
  const cloudWarning = store.users.find(user => user.id === id)?.cloudLinked
    ? '\n\nThis also deletes the Cloud account on the next sync unless it belongs to another LAN. In that case, only this LAN’s access is removed.'
    : '';
  if (!confirm(`Delete user "${email}"? This cannot be undone.${cloudWarning}`)) return;
  try {
    await store.deleteUser(id);
  } catch (err: any) {
    error.value = err?.response?.data?.message || 'Failed to delete user';
  }
}

function handlePageChange(page: number) {
  fetchUsers(page);
}
</script>

<template>
  <PageLayout :loading="store.loading">
    <template #title>Users</template>
    <template #actions>
      <button class="btn btn-outline btn-sm" :disabled="store.loading" @click="fetchUsers()">Refresh users</button>
    </template>

    <div v-if="error" class="alert alert-error text-sm py-2 mb-4">{{ error }}</div>

    <!-- Users grid -->
    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      <UserCard
        v-for="user in store.users"
        :key="user.id"
        :user="user"
        :current-user-id="currentUser?.id"
        @delete="handleDelete"
      />
      <!-- Create user card -->
      <div
        v-if="authConfigLoaded && !auth.cloudSignupUrl"
        class="card bg-base-100 shadow-md hover:shadow-xl transition-all cursor-pointer border-2 border-dashed border-base-300 flex items-center justify-center min-h-[140px]"
        @click="router.push('/users/new')"
      >
        <div class="text-center p-4">
          <div class="text-2xl mb-1 opacity-40">+</div>
          <p class="text-sm opacity-60">Create User</p>
        </div>
      </div>
    </div>

    <!-- Empty state -->
    <div v-if="!store.loading && store.users.length === 0" class="flex flex-col items-center justify-center py-16">
      <div class="text-4xl mb-4 opacity-20">👤</div>
      <p class="text-sm opacity-50">No users found.</p>
    </div>

    <Pagination
      v-if="store.meta.totalPages > 1"
      :current-page="store.meta.page"
      :total-pages="store.meta.totalPages"
      @page-change="handlePageChange"
    />
  </PageLayout>
</template>
