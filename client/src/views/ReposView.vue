<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { HardDriveDownload } from 'lucide-vue-next';
import { useReposStore } from '../stores/repos';
import { useAuthStore } from '../stores/auth';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import { formatDate } from '../utils/format';

const router = useRouter();
const store = useReposStore();
const auth = useAuthStore();
const { repos, meta, loading, searchTerm, healthMap, healthLoading } = storeToRefs(store);

const currentPage = ref(1);
const searchInput = ref(searchTerm.value);
const loadError = ref('');
const deleting = ref(false);
const deleteTarget = ref<{ id: number; name: string } | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

async function loadRepos() {
  loadError.value = '';
  try {
    await store.fetchRepos({ page: currentPage.value });
    checkAllHealth();
  } catch (e: any) {
    loadError.value = e?.response?.data?.message || 'Failed to load repositories.';
  }
}

/** Fetch health for repos we have not checked yet on this page. */
function checkAllHealth() {
  for (const repo of repos.value) {
    if (!healthMap.value[repo.id] && !healthLoading.value[repo.id]) {
      void store.fetchHealth(repo.id);
    }
  }
}

function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    currentPage.value = 1;
    store.setSearch(searchInput.value.trim());
    loadRepos();
  }, 300);
}

function handlePageChange(page: number) {
  currentPage.value = page;
  loadRepos();
}

function openDelete(repo: { id: number; name: string }) {
  deleteTarget.value = repo;
}

async function handleDelete() {
  if (!deleteTarget.value) return;
  deleting.value = true;
  try {
    await store.deleteRepo(deleteTarget.value.id);
    deleteTarget.value = null;
    // Deleting the only row on a page would leave us past the last page.
    if (repos.value.length === 0 && currentPage.value > 1) {
      currentPage.value -= 1;
    }
    await loadRepos();
  } catch (e: any) {
    loadError.value = e?.response?.data?.message || 'Failed to delete repository.';
  } finally {
    deleting.value = false;
  }
}

onMounted(() => {
  if (auth.user?.role !== 'admin') {
    router.replace('/');
    return;
  }
  loadRepos();
});

onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Repositories</template>
    <template #subtitle>Remote lanNexus2 repositories you can browse and import games from</template>

    <template #actions>
      <router-link to="/repos/new" class="btn btn-primary btn-sm">Add Repository</router-link>
    </template>

    <div v-if="loadError" class="alert alert-error text-sm py-2 mb-4">{{ loadError }}</div>

    <!-- Filters -->
    <div class="flex flex-wrap gap-2 mb-4">
      <input
        v-model="searchInput"
        type="text"
        placeholder="Search by name..."
        class="input input-bordered input-sm w-56"
        @input="onSearchInput"
      />
    </div>

    <!-- Repositories table -->
    <div class="bg-base-100 rounded-xl shadow overflow-hidden">
      <div class="overflow-x-auto">
        <table class="table table-sm">
          <thead>
            <tr>
              <th>Name</th>
              <th>Base URL</th>
              <th>Health</th>
              <th>Created</th>
              <th class="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="repo in repos" :key="repo.id">
              <td>
                <router-link :to="`/repos/${repo.id}/games`" class="link link-hover font-medium text-sm">
                  {{ repo.name }}
                </router-link>
              </td>
              <td>
                <span class="font-mono text-sm opacity-80">{{ repo.baseUrl }}</span>
              </td>
              <td>
                <span v-if="healthLoading[repo.id]" class="badge badge-sm badge-ghost gap-1">
                  <span class="loading loading-spinner loading-xs"></span>
                  Checking
                </span>
                <span v-else-if="healthMap[repo.id]?.reachable" class="badge badge-sm badge-success gap-1">
                  Online
                  <span v-if="healthMap[repo.id].latencyMs != null" class="opacity-70">
                    {{ healthMap[repo.id].latencyMs }}ms
                  </span>
                </span>
                <span v-else-if="healthMap[repo.id]" class="badge badge-sm badge-error gap-1">
                  Offline
                </span>
                <span v-else class="badge badge-sm badge-ghost">Unknown</span>
              </td>
              <td class="text-sm opacity-60">{{ formatDate(repo.createdAt) }}</td>
              <td>
                <div class="flex gap-1 justify-end">
                  <router-link :to="`/repos/${repo.id}/games`" class="btn btn-sm btn-outline">
                    Browse Games
                  </router-link>
                  <router-link :to="`/repos/${repo.id}/servers`" class="btn btn-sm btn-outline">
                    Browse Servers
                  </router-link>
                  <router-link :to="`/repos/${repo.id}/edit`" class="btn btn-sm btn-ghost">
                    Edit
                  </router-link>
                  <button class="btn btn-sm btn-error" @click="openDelete(repo)">Delete</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Empty state -->
      <div v-if="!loading && repos.length === 0" class="flex flex-col items-center justify-center py-16">
        <HardDriveDownload class="w-10 h-10 mb-3 opacity-20" />
        <p class="text-sm opacity-50">No repositories registered.</p>
        <router-link to="/repos/new" class="btn btn-sm btn-primary mt-4">Add Repository</router-link>
      </div>
    </div>

    <Pagination
      v-if="meta.totalPages > 1"
      :current-page="currentPage"
      :total-pages="meta.totalPages"
      @page-change="handlePageChange"
    />
  </PageLayout>

  <!-- Delete confirmation modal -->
  <div v-if="deleteTarget" class="modal modal-open">
    <div class="modal-box">
      <h3 class="font-bold text-lg">Delete Repository</h3>
      <p class="py-4">
        Are you sure you want to delete <strong>{{ deleteTarget.name }}</strong>? Games already imported
        from it will stay in your library. This action cannot be undone.
      </p>
      <div class="modal-action">
        <button class="btn btn-ghost" :disabled="deleting" @click="deleteTarget = null">Cancel</button>
        <button class="btn btn-error" :disabled="deleting" @click="handleDelete">
          <span v-if="deleting" class="loading loading-spinner loading-sm"></span>
          Delete
        </button>
      </div>
    </div>
  </div>
</template>
