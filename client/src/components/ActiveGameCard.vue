<script setup lang="ts">
import { getAvatarUrl } from '../api/avatars';

export interface CardPlayer {
  userName: string | null;
  userEmail: string;
  avatarOptions?: Record<string, unknown> | null;
}

defineProps<{
  heroImage?: string | null;
  headerImage?: string | null;
  logo?: string | null;
  icon?: string | null;
  name: string;
  playerCount: number;
  players: CardPlayer[];
}>();

const avatarCache = new Map<string, string>();

function avatarSrc(email: string, avatarOptions?: Record<string, unknown> | null): string {
  if (!avatarCache.has(email)) {
    avatarCache.set(email, getAvatarUrl(avatarOptions || { seed: email }, 'svg'));
  }
  return avatarCache.get(email)!;
}
</script>

<template>
  <div class="rounded-xl overflow-hidden relative h-full">
    <!-- Background hero image -->
    <img
      v-if="heroImage || headerImage"
      :src="heroImage || headerImage!"
      :alt="name"
      class="absolute inset-0 w-full h-full object-cover"
    />
    <div v-else class="absolute inset-0 bg-base-300" />

    <!-- Dark overlay -->
    <div class="absolute inset-0 bg-black/40" />

    <!-- Logo centered, main focus -->
    <div class="relative z-10 flex items-center justify-center h-full p-4">
      <img
        v-if="logo || icon"
        :src="logo || icon!"
        :alt="name"
        class="max-h-32 max-w-full object-contain drop-shadow-lg"
      />
      <span v-else class="text-2xl font-bold text-white/60 truncate">{{ name }}</span>
    </div>

    <!-- Player count badge -->
    <div class="absolute top-3 right-3 z-10">
      <span class="badge badge-success badge-lg font-bold">{{ playerCount }} playing</span>
    </div>

    <!-- Player avatars along the bottom inside the hero -->
    <div v-if="players.length > 0" class="absolute bottom-0 left-0 right-0 z-10 flex items-end gap-1 p-2 bg-gradient-to-t from-black/60 to-transparent">
      <div
        v-for="player in players"
        :key="player.userEmail"
        class="w-8 h-8 rounded overflow-hidden bg-base-300 flex-shrink-0 ring-2 ring-white/30"
      >
        <img :src="avatarSrc(player.userEmail, player.avatarOptions)" :alt="player.userName || player.userEmail" class="w-full h-full object-cover" />
      </div>
    </div>
  </div>
</template>
