<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { SearchX } from 'lucide-vue-next';
import { useAuthStore } from '../stores/auth';
import PageLayout from '../components/PageLayout.vue';
import {
  endpointDefinitions,
  type EndpointDefinition,
  type HttpMethod,
  type AuthRequirement,
} from '../config/api-reference';

const auth = useAuthStore();
const { user: currentUser } = storeToRefs(auth);
const router = useRouter();

const filterCategory = ref('all');
const searchText = ref('');

const categories = computed(() => {
  const cats = new Set(endpointDefinitions.map((e) => e.category));
  return ['all', ...Array.from(cats)];
});

const filteredDefinitions = computed(() => {
  let result = endpointDefinitions;
  if (filterCategory.value !== 'all') {
    result = result.filter((e) => e.category === filterCategory.value);
  }
  const search = searchText.value.trim().toLowerCase();
  if (search) {
    result = result.filter(
      (e) =>
        e.method.toLowerCase().includes(search) ||
        e.path.toLowerCase().includes(search) ||
        e.description.toLowerCase().includes(search) ||
        e.category.toLowerCase().includes(search) ||
        e.query?.some((p) => p.name.toLowerCase().includes(search)) ||
        e.body?.some((p) => p.name.toLowerCase().includes(search)),
    );
  }
  return result;
});

const groupedDefinitions = computed(() => {
  const groups: Array<{ category: string; endpoints: EndpointDefinition[] }> = [];
  for (const endpoint of filteredDefinitions.value) {
    let group = groups.find((g) => g.category === endpoint.category);
    if (!group) {
      group = { category: endpoint.category, endpoints: [] };
      groups.push(group);
    }
    group.endpoints.push(endpoint);
  }
  return groups;
});

const METHOD_BADGE: Record<HttpMethod, string> = {
  GET: 'badge-info',
  POST: 'badge-success',
  PUT: 'badge-warning',
  PATCH: 'badge-accent',
  DELETE: 'badge-error',
};

const AUTH_BADGE: Record<AuthRequirement, string> = {
  public: 'badge-ghost',
  auth: 'badge-outline',
  moderator: 'badge-warning',
  admin: 'badge-error',
};

const AUTH_LABEL: Record<AuthRequirement, string> = {
  public: 'Public',
  auth: 'Auth',
  moderator: 'Moderator',
  admin: 'Admin',
};

onMounted(() => {
  if (currentUser.value?.role !== 'admin') {
    router.replace('/');
  }
});
</script>

<template>
  <PageLayout>
    <template #title>REST API Reference</template>
    <template #subtitle>Self-documenting HTTP endpoint reference for the lanNexus2 API</template>

    <div class="flex flex-col gap-6">
      <!-- Filters -->
      <div class="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-base-300">
        <span class="text-sm opacity-70">
          {{ filteredDefinitions.length }} of {{ endpointDefinitions.length }} endpoints
        </span>
        <div class="flex gap-2 flex-wrap">
          <input
            v-model="searchText"
            type="text"
            placeholder="Search method, path, description..."
            aria-label="Search endpoints"
            class="input input-sm input-bordered w-full sm:w-64"
          />
          <select
            v-model="filterCategory"
            aria-label="Filter by category"
            class="select select-sm select-bordered"
          >
            <option v-for="cat in categories" :key="cat" :value="cat">
              {{ cat === 'all' ? 'All Categories' : cat }}
            </option>
          </select>
        </div>
      </div>

      <!-- Grouped endpoint cards -->
      <div v-for="group in groupedDefinitions" :key="group.category" class="flex flex-col gap-3">
        <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide">
          {{ group.category }}
        </h3>

        <div class="flex flex-col gap-3">
          <div
            v-for="endpoint in group.endpoints"
            :key="endpoint.id"
            class="card bg-base-100 shadow-md"
          >
            <div class="card-body p-4">
              <div class="flex items-center gap-2 flex-wrap">
                <span
                  class="badge badge-sm font-mono"
                  :class="METHOD_BADGE[endpoint.method]"
                >
                  {{ endpoint.method }}
                </span>
                <code class="text-sm font-mono font-bold break-all">{{ endpoint.path }}</code>
                <span
                  class="badge badge-sm"
                  :class="AUTH_BADGE[endpoint.auth]"
                >
                  {{ AUTH_LABEL[endpoint.auth] }}
                </span>
              </div>

              <p class="text-sm opacity-70 mt-1">{{ endpoint.description }}</p>

              <p v-if="endpoint.notes" class="text-xs opacity-50 mt-2">
                {{ endpoint.notes }}
              </p>

              <!-- Query parameters -->
              <div v-if="endpoint.query && endpoint.query.length > 0" class="mt-3">
                <div class="text-xs font-semibold opacity-50 uppercase tracking-wide mb-2">
                  Query Parameters
                </div>
                <div class="overflow-x-auto">
                  <table class="table table-xs table-zebra w-full">
                    <thead>
                      <tr>
                        <th class="w-1/4">Name</th>
                        <th class="w-1/4">Type</th>
                        <th>Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="param in endpoint.query" :key="param.name">
                        <td class="font-mono text-xs">
                          {{ param.name }}
                          <span v-if="param.required" class="text-error">*</span>
                        </td>
                        <td>
                          <span class="badge badge-outline text-xs font-mono">{{ param.type }}</span>
                        </td>
                        <td class="text-sm">{{ param.description }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <!-- Request body -->
              <div v-if="endpoint.body && endpoint.body.length > 0" class="mt-3">
                <div class="text-xs font-semibold opacity-50 uppercase tracking-wide mb-2">
                  Request Body
                </div>
                <div class="overflow-x-auto">
                  <table class="table table-xs table-zebra w-full">
                    <thead>
                      <tr>
                        <th class="w-1/4">Name</th>
                        <th class="w-1/4">Type</th>
                        <th>Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="param in endpoint.body" :key="param.name">
                        <td class="font-mono text-xs">
                          {{ param.name }}
                          <span v-if="param.required" class="text-error">*</span>
                        </td>
                        <td>
                          <span class="badge badge-outline text-xs font-mono">{{ param.type }}</span>
                        </td>
                        <td class="text-sm">{{ param.description }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Empty state -->
      <div
        v-if="filteredDefinitions.length === 0"
        class="flex flex-col items-center justify-center py-12 opacity-50"
      >
        <SearchX class="w-10 h-10 mb-3" />
        <p class="text-sm">No endpoints match the current filter.</p>
      </div>
    </div>
  </PageLayout>
</template>
