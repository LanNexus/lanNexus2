<script setup lang="ts">
useSeoMeta({ title: 'Other activities' });
const { data: catalog, error } = await useFetch('/api/catalog-view/events');
const activities = computed(() => catalog.value?.state === 'ready' ? catalog.value.unassignedActivities : []);
</script>

<template>
  <section class="mx-auto max-w-4xl space-y-5 px-6 py-10 sm:py-14" aria-labelledby="activities-heading">
    <NuxtLink class="link link-primary" to="/events">All events</NuxtLink>
    <h1 id="activities-heading" class="text-3xl font-bold">Other activities</h1>
    <p v-if="error" class="alert alert-error" role="alert">Could not load activities.</p>
    <div v-else-if="catalog?.state === 'ready' && activities.length">
      <p class="mb-4 text-sm text-base-content/70">All times are shown in UTC.</p>
      <ActivityTimeline :activities="activities" />
    </div>
    <p v-else class="alert">No other activities are available.</p>
  </section>
</template>
