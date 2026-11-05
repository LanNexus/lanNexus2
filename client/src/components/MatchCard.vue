<script setup lang="ts">
defineProps<{
  matches: Array<{
    id: string;
    name: string;
    image?: string | null;
    metascore?: string | null;
    platforms?: string[];
  }>;
  selectedId: string | null;
  title: string;
  description: string;
}>();

const emit = defineEmits<{
  select: [id: string];
}>();
</script>

<template>
  <div class="card bg-base-100 shadow-md">
    <div class="card-body">
      <h3 class="card-title text-base">
        {{ matches.length === 1 ? title : `Multiple ${title}s` }}
      </h3>
      <p class="text-sm opacity-60">{{ description }}</p>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mt-2">
        <button
          v-for="match in matches"
          :key="match.id"
          class="btn btn-sm h-auto py-2"
          :class="selectedId === match.id ? 'btn-primary' : 'btn-outline'"
          @click="emit('select', match.id)"
        >
          <div class="flex items-center gap-3 w-full text-left">
            <div class="w-20 h-12 rounded bg-base-300 overflow-hidden flex-shrink-0">
              <img
                v-if="match.image"
                :src="match.image"
                :alt="match.name"
                class="w-full h-full object-cover"
              />
              <div v-else class="w-full h-full flex items-center justify-center opacity-20">
                <svg xmlns="http://www.w3.org/2000/svg" class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              </div>
            </div>
            <div class="min-w-0 flex-1">
              <span class="font-medium text-sm truncate block">{{ match.name }}</span>
              <div class="flex gap-2 items-center mt-1">
                <span class="text-xs opacity-50">ID: {{ match.id }}</span>
                <span v-if="match.metascore" class="badge badge-xs badge-success">{{ match.metascore }}</span>
              </div>
              <div class="flex gap-1 mt-1" v-if="match.platforms?.length">
                <span v-for="p in match.platforms" :key="p" class="badge badge-xs badge-ghost">{{ p }}</span>
              </div>
            </div>
          </div>
        </button>
      </div>
    </div>
  </div>
</template>
