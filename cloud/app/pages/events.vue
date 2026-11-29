<script setup lang="ts">
import type { CatalogBrowseResult } from '#shared/catalog';

const description = 'Find out what’s planned, from LAN events to activities.';
useSeoMeta({ title: 'Events', description });

const { data: catalog, error } = await useFetch<CatalogBrowseResult>('/api/catalog-view/events');
</script>

<template>
  <section class="mx-auto max-w-5xl px-6 py-10 sm:py-14" aria-labelledby="section-heading">
    <div class="mb-8">
      <h1 id="section-heading" class="text-3xl font-bold sm:text-4xl">Events</h1>
      <p class="mt-2 text-base-content/80">{{ description }}</p>
      <p v-if="catalog?.state === 'ready'" class="mt-2 text-sm text-base-content/70">All times are shown in UTC.</p>
    </div>

    <p v-if="error" class="alert alert-error" role="alert">Could not load this section of the catalog.</p>
    <p v-else-if="catalog?.state === 'private'" class="alert">Catalog browsing is disabled on this Cloud instance.</p>
    <p v-else-if="catalog?.state === 'unpublished'" class="alert">
      No catalog has been pushed yet. Use <strong>Admin → Cloud → Push to Cloud</strong> on LanNexus.
    </p>
    <div v-else-if="catalog?.state === 'ready'" id="activities" class="scroll-mt-6 space-y-8">
      <p v-if="!catalog.items.length" class="alert">No events are in this catalog yet.</p>
      <ol v-else class="space-y-6">
        <li v-for="(event, index) in catalog.items" :key="index" class="overflow-hidden rounded-box border border-base-300">
          <article :aria-labelledby="`event-${index}`">
            <div class="flex flex-wrap items-center gap-5 px-5 py-6 sm:px-7">
              <img v-if="event.imageUrl" :src="event.imageUrl" alt="" class="h-16 w-auto max-w-40 object-contain" loading="lazy" />
              <div class="min-w-0">
                <h2 :id="`event-${index}`" class="text-2xl font-bold wrap-anywhere">{{ event.name }}</h2>
                <p v-if="event.startDate || event.endDate" class="mt-1 text-sm font-medium text-base-content/80">
                  <NuxtTime
                    v-if="event.startDate"
                    :datetime="event.startDate"
                    locale="en" time-zone="UTC" date-style="medium" time-style="short" hour-cycle="h23"
                  />
                  <span v-if="event.endDate">
                    {{ event.startDate ? ' – ' : 'Ends ' }}
                    <NuxtTime :datetime="event.endDate" locale="en" time-zone="UTC" date-style="medium" time-style="short" hour-cycle="h23" />
                  </span>
                </p>
                <p v-if="event.description" class="mt-2 wrap-anywhere whitespace-pre-wrap text-base-content/80">
                  {{ event.description }}
                </p>
                <EventVenuePrices :venue="event.venue" :prices="event.prices" :ticket-types="event.ticketTypes" class="mt-3 sm:grid-cols-2" />
              </div>
            </div>
            <div class="border-t border-base-300 bg-base-200/45 px-5 py-5 sm:px-7">
              <h3 class="mb-3 text-lg font-bold">Activities</h3>
              <ActivityTimeline :activities="event.activities" :start-date="event.startDate" :end-date="event.endDate" />
            </div>
          </article>
        </li>
      </ol>

      <section v-if="catalog.unassignedActivities.length" aria-labelledby="other-activities">
        <h2 id="other-activities" class="mb-3 text-xl font-bold">Other activities</h2>
        <ActivityTimeline :activities="catalog.unassignedActivities" />
      </section>
    </div>
  </section>
</template>
