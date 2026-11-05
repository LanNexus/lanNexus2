<script setup lang="ts">
import { useRouter } from 'vue-router';
import PageLayout from '../components/PageLayout.vue';

const router = useRouter();
</script>

<template>
  <PageLayout title="Page Not Found" subtitle="404">
    <div class="flex flex-col items-center justify-center py-16">
      <h2 class="text-6xl font-bold opacity-20">404</h2>
      <p class="text-sm opacity-60 mt-4">The page you're looking for doesn't exist.</p>
      <div class="flex gap-2 mt-8">
        <button class="btn btn-primary" @click="router.push('/')">Go Home</button>
        <button class="btn btn-ghost" @click="router.back()">Go Back</button>
      </div>
    </div>
  </PageLayout>
</template>
