<script setup lang="ts">
import { onMounted } from 'vue';
import { useAuthStore } from './stores/auth';
import { storeToRefs } from 'pinia';
import AppNavbar from './components/AppNavbar.vue';
import LoadingSpinner from './components/LoadingSpinner.vue';

const auth = useAuthStore();
const { user, loading } = storeToRefs(auth);

onMounted(auth.loadUser);
</script>

<template>
  <div class="min-h-screen bg-base-200">
    <AppNavbar />

    <main class="container mx-auto p-4">
      <LoadingSpinner v-if="loading" />
      <router-view v-else />
    </main>
  </div>
</template>
