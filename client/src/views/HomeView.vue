<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import { getBrandingText, type BrandingText } from '../api/admin';

const auth = useAuthStore();
const { user } = storeToRefs(auth);
const branding = ref<BrandingText | null>(null);

onMounted(async () => {
  try {
    branding.value = await getBrandingText();
  } catch {
    // Keep the default homepage copy if branding is unavailable.
  }
});
</script>

<template>
  <div class="flex flex-col items-center justify-center min-h-[60vh]">
    <div class="text-center">
      <h1 class="text-5xl font-bold mb-4">lanNexus2</h1>
      <p v-if="branding?.slogan" class="mb-4 text-2xl font-semibold break-words">{{ branding.slogan }}</p>
      <p class="text-lg opacity-70 mb-8 max-w-md mx-auto whitespace-pre-line break-words">{{ branding?.description ?? 'Game server management platform — organize, configure, and launch your game servers.' }}</p>
      <div class="flex justify-center gap-3">
        <router-link to="/games" class="btn btn-primary btn-lg">Browse Games</router-link>
        <router-link v-if="!user" to="/login" class="btn btn-outline btn-lg">Login</router-link>
      </div>
    </div>
  </div>
</template>
