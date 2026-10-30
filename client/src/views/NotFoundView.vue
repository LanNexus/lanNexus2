<script setup lang="ts">
import { useRouter } from 'vue-router';

const router = useRouter();
</script>

<template>
  <div class="flex flex-col items-center justify-center py-24">
    <h1 class="text-6xl font-bold opacity-30">404</h1>
    <p class="text-xl mt-4 opacity-70">Page not found</p>
    <p class="text-sm opacity-50 mt-2">The page you're looking for doesn't exist.</p>
    <div class="flex gap-2 mt-6">
      <button class="btn btn-primary" @click="router.push('/')">Go Home</button>
      <button class="btn btn-ghost" @click="router.back()">Go Back</button>
    </div>
  </div>
</template>
