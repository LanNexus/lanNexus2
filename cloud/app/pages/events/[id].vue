<script setup lang="ts">
import type { ScheduledEvent } from '#shared/catalog';

definePageMeta({ key: route => route.path });

const id = String(useRoute().params.id);
const { data: event, error } = await useFetch<ScheduledEvent>(`/api/catalog-view/events/${encodeURIComponent(id)}`);
if (error.value || !event.value) {
  throw createError({
    statusCode: error.value?.statusCode ?? 500,
    statusMessage: error.value?.statusCode === 404 ? 'Event not found' : 'Could not load event',
  });
}
const { data: account, refresh: refreshAccount } = await useFetch('/api/identity/account');

useSeoMeta({ title: () => event.value?.name, description: () => event.value?.description ?? undefined });

onMounted(() => {
  if (account.value?.enabled && !account.value.user) void refreshAccount();
});
</script>

<template>
  <article v-if="event" class="mx-auto max-w-4xl px-6 py-10 sm:py-14" aria-labelledby="event-heading">
    <nav class="mb-6 flex flex-wrap justify-between gap-3" aria-label="Event navigation">
      <NuxtLink class="link link-primary" to="/events">All events</NuxtLink>
      <NuxtLink v-if="account?.user" class="link link-primary" to="/orders">My ticket orders</NuxtLink>
    </nav>
    <div class="overflow-hidden rounded-box border border-base-300">
      <header class="flex flex-wrap items-start gap-5 px-5 py-6 sm:px-7">
        <img v-if="event.imageUrl" :src="event.imageUrl" alt="" class="h-20 w-auto max-w-44 object-contain" />
        <div class="min-w-0 flex-1">
          <p v-if="event.isPast" class="badge badge-neutral mb-2">Past event</p>
          <h1 id="event-heading" class="text-3xl font-bold wrap-anywhere sm:text-4xl">{{ event.name }}</h1>
          <EventDates :start-date="event.startDate" :end-date="event.endDate" class="mt-2 text-sm text-base-content/80" />
          <p v-if="event.isPast" class="mt-2 font-medium">This event has ended.</p>
          <p v-if="event.description" class="mt-3 wrap-anywhere whitespace-pre-wrap text-base-content/80">{{ event.description }}</p>
          <EventVenuePrices :venue="event.venue" :prices="event.prices" :ticket-types="event.ticketTypes" class="mt-4 sm:grid-cols-2" />
        </div>
      </header>
      <TicketReservation
        v-if="event.ticketOffer && event.ticketTypes?.length"
        :key="event.ticketOffer.revision"
        :offer="event.ticketOffer"
        :ticket-types="event.ticketTypes"
        :signed-in="Boolean(account?.user)"
      />
      <section class="border-t border-base-300 bg-base-200/45 px-5 py-5 sm:px-7" aria-labelledby="schedule-heading">
        <h2 id="schedule-heading" class="mb-1 text-xl font-bold">Activity timeline</h2>
        <p class="mb-4 text-sm text-base-content/70">All times are shown in UTC.</p>
        <ActivityTimeline :activities="event.activities" :start-date="event.startDate" :end-date="event.endDate" />
      </section>
    </div>
  </article>
</template>
