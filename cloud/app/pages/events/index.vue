<script setup lang="ts">
useSeoMeta({ title: 'Events', description: 'Browse upcoming and past LAN events.' });

const { data: catalog, error } = await useFetch('/api/catalog-view/events');
const { data: account } = await useFetch('/api/identity/account');
const groups = computed(() => {
  const items = catalog.value?.state === 'ready' ? catalog.value.items : [];
  return [
    { id: 'current-events', title: 'Upcoming and current events', items: items.filter(event => !event.isPast) },
    { id: 'past-events', title: 'Past events', items: items.filter(event => event.isPast) },
  ].filter(group => group.items.length);
});
</script>

<template>
  <section class="mx-auto max-w-4xl px-6 py-10 sm:py-14" aria-labelledby="events-heading">
    <div class="mb-8 flex flex-wrap items-baseline justify-between gap-3">
      <h1 id="events-heading" class="text-3xl font-bold sm:text-4xl">Events</h1>
      <NuxtLink v-if="account?.user" class="link link-primary" to="/orders">My ticket orders</NuxtLink>
    </div>

    <p v-if="error" class="alert alert-error" role="alert">Could not load events.</p>
    <p v-else-if="catalog?.state === 'private'" class="alert">Catalog browsing is disabled on this Cloud instance.</p>
    <p v-else-if="catalog?.state === 'unpublished'" class="alert">
      No catalog has been pushed yet. Use <strong>Admin → Cloud → Push to Cloud</strong> on LanNexus.
    </p>
    <div v-else-if="catalog?.state === 'ready'" class="space-y-8">
      <p v-if="!groups.length" class="alert">No events are in this catalog yet.</p>
      <section v-for="group in groups" :key="group.id" :aria-labelledby="group.id">
        <h2 :id="group.id" class="mb-3 text-xl font-bold">{{ group.title }}</h2>
        <ul class="divide-y divide-base-300 overflow-hidden rounded-box border border-base-300">
          <li v-for="event in group.items" :key="event.id">
            <NuxtLink :to="`/events/${event.id}`" class="flex items-center gap-4 p-4 hover:bg-base-200 focus-visible:bg-base-200 sm:px-5">
              <img v-if="event.imageUrl" :src="event.imageUrl" alt="" class="h-12 w-16 shrink-0 object-contain" loading="lazy" />
              <div class="min-w-0 grow">
                <h3 class="font-bold wrap-anywhere">{{ event.name }}</h3>
                <EventDates :start-date="event.startDate" :end-date="event.endDate" class="text-sm text-base-content/80" />
                <p v-if="event.venue" class="truncate text-sm text-base-content/80">{{ event.venue }}</p>
              </div>
              <span v-if="event.isPast" class="badge badge-ghost shrink-0">Ended</span>
            </NuxtLink>
          </li>
        </ul>
      </section>
      <NuxtLink v-if="catalog.unassignedActivities.length" id="activities" class="link link-primary" to="/activities">Other activities</NuxtLink>
    </div>
  </section>
</template>
