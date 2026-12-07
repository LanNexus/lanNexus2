<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useAuthStore } from './stores/auth';
import { storeToRefs } from 'pinia';
import AppNavbar from './components/AppNavbar.vue';
import LoadingSpinner from './components/LoadingSpinner.vue';
import ToastContainer from './components/ToastContainer.vue';
import { wsService } from './services/websocket';

const auth = useAuthStore();
const { user, loading } = storeToRefs(auth);
const route = useRoute();

const isDashboard = computed(() => route.path === '/dashboard');

watch(() => user.value?.id, (id) => {
  wsService.disconnect();
  if (id != null) wsService.connect();
}, { immediate: true });

onUnmounted(() => wsService.disconnect());
onMounted(auth.loadUser);
</script>

<template>
  <div class="min-h-screen bg-base-200" :class="{ 'h-screen overflow-hidden': isDashboard }">
    <AppNavbar v-if="!isDashboard" />

    <main v-if="!isDashboard" class="container mx-auto px-6 py-8 max-w-5xl">
      <LoadingSpinner v-if="loading" />
      <router-view v-show="!loading" />
    </main>

    <router-view v-if="isDashboard" v-show="!loading" />
    <ToastContainer />
  </div>
</template>
