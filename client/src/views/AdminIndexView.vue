<script setup lang="ts">
import { onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ArrowRight } from 'lucide-vue-next';
import { storeToRefs } from 'pinia';
import { useAuthStore } from '../stores/auth';
import PageLayout from '../components/PageLayout.vue';
import { adminPages } from '../config/navigation';

const auth = useAuthStore();
const { user } = storeToRefs(auth);
const router = useRouter();

// Redirect non-admins
onMounted(() => {
  if (user.value?.role !== 'admin') {
    router.replace('/');
  }
});
</script>

<template>
  <PageLayout>
    <template #title>Admin</template>
    <template #subtitle>Tools for managing games, servers, users, and server settings</template>

    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      <router-link
        v-for="page in adminPages"
        :key="page.path"
        :to="page.path"
        class="card bg-base-100 shadow-md hover:shadow-lg hover:-translate-y-0.5 transition-all"
      >
        <div class="card-body gap-3">
          <div class="flex items-center gap-3">
            <div class="rounded-lg bg-base-300/60 p-2">
              <component :is="page.icon" :size="20" />
            </div>
            <h2 class="card-title text-base">{{ page.label }}</h2>
          </div>
          <p class="text-sm opacity-70">{{ page.description }}</p>
          <div class="card-actions justify-end mt-1">
            <ArrowRight :size="16" class="opacity-50" />
          </div>
        </div>
      </router-link>
    </div>
  </PageLayout>
</template>
