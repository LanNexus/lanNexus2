<script setup lang="ts">
import type { AdminUser } from '../api/admin';
import { getAvatarUrl } from '../api/avatars';

const props = defineProps<{
  user: AdminUser;
  currentUserId?: number;
}>();

const emit = defineEmits<{
  delete: [id: number, email: string];
}>();

function avatarSrc(): string {
  return getAvatarUrl(props.user.avatarOptions || { seed: 'user' }, 'svg');
}
</script>

<template>
  <div class="card bg-base-100 shadow-md">
    <div class="card-body p-4">
      <div class="flex items-start gap-4">
        <div class="avatar">
          <div class="w-12 h-12 rounded-lg overflow-hidden bg-base-300">
            <img :src="avatarSrc()" :alt="user.displayName || user.email || 'Player'" class="w-full h-full object-cover" />
          </div>
        </div>
        <div class="min-w-0 flex-1">
          <h2 class="font-medium text-base truncate">{{ user.displayName || user.email }}</h2>
          <p class="text-sm opacity-60 truncate">{{ user.email }}</p>
          <div class="flex gap-2 mt-2 items-center">
            <span class="badge badge-sm" :class="user.role === 'admin' ? 'badge-primary' : 'badge-ghost'">{{ user.role }}</span>
            <span class="text-xs opacity-50">{{ new Date(user.createdAt).toLocaleDateString() }}</span>
          </div>
        </div>
      </div>
      <div class="card-actions justify-end mt-2">
        <router-link :to="`/users/${user.id}/edit`" class="btn btn-sm">Edit</router-link>
        <button
          class="btn btn-sm btn-error"
          :disabled="user.id === currentUserId"
          @click="emit('delete', user.id, user.email || user.displayName || 'Player')"
        >
          Delete
        </button>
      </div>
    </div>
  </div>
</template>
