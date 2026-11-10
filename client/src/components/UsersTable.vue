<script setup lang="ts">
import type { AdminUser } from '../api/admin';
import DataTable from './DataTable.vue';
import { getAvatarUrl } from '../api/avatars';

defineProps<{
  users: AdminUser[];
  currentUserId?: number;
}>();

const emit = defineEmits<{
  delete: [id: number, email: string];
}>();

function avatarSrc(options: Record<string, unknown> | null | undefined): string {
  return getAvatarUrl(options || { seed: 'user' }, 'svg');
}
</script>

<template>
  <DataTable :items="users">
    <template #default="{ items }">
      <thead>
        <tr>
          <th>Avatar</th>
          <th>ID</th>
          <th>Email</th>
          <th>Display Name</th>
          <th>Role</th>
          <th>Created</th>
          <th class="text-right">Actions</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="user in items" :key="user.id">
          <td>
            <div class="avatar">
              <div class="w-10 h-10 rounded-lg overflow-hidden bg-base-300">
                <img :src="avatarSrc(user.avatarOptions)" :alt="user.displayName || user.email || 'Player'" class="w-full h-full object-cover" />
              </div>
            </div>
          </td>
          <td>{{ user.id }}</td>
          <td class="font-medium">{{ user.email }}</td>
          <td class="opacity-70">{{ user.displayName || '—' }}</td>
          <td>{{ user.role }}</td>
          <td class="text-sm opacity-70">{{ new Date(user.createdAt).toLocaleDateString() }}</td>
          <td class="text-right">
            <router-link :to="`/users/${user.id}/edit`" class="btn btn-sm btn-ghost">Edit</router-link>
            <button
              class="btn btn-sm btn-error"
              :disabled="user.id === currentUserId"
              @click="emit('delete', user.id, user.email || user.displayName || 'Player')"
            >
              Delete
            </button>
          </td>
        </tr>
      </tbody>
    </template>
  </DataTable>
</template>
