<script setup lang="ts">
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';

const auth = useAuthStore();
const { user } = storeToRefs(auth);
</script>

<template>
  <div class="flex flex-col items-center justify-center min-h-[60vh]">
    <div class="text-center">
      <h1 class="text-5xl font-bold mb-4">lanNexus2</h1>
      <p class="text-lg opacity-70 mb-8 max-w-md mx-auto">Game server management platform — organize, configure, and launch your game servers.</p>
      <div class="flex justify-center gap-3">
        <router-link to="/games" class="btn btn-primary btn-lg">Browse Games</router-link>
        <router-link v-if="!user" to="/login" class="btn btn-outline btn-lg">Login</router-link>
      </div>
    </div>
  </div>
</template>
