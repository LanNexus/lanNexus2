<script setup lang="ts">
import { DEFAULT_SITE_NAME } from '#shared/catalog';

const { data: site } = await useCatalogSite();
const description = 'Get your crew together for a LAN party. Meet other players and find your next LAN event.';

useSeoMeta({
  title: DEFAULT_SITE_NAME,
  description: () => site.value?.description ?? description,
  ogTitle: DEFAULT_SITE_NAME,
  ogDescription: () => site.value?.description ?? description,
});
</script>

<template>
  <section class="border-b border-base-300 bg-base-200" aria-labelledby="welcome-heading">
    <div class="mx-auto grid max-w-6xl items-center gap-10 px-6 py-16 sm:py-24 lg:grid-cols-2">
      <div class="min-w-0">
        <h1 id="welcome-heading" class="wrap-anywhere text-4xl leading-tight font-bold tracking-tight sm:text-6xl">
          <template v-if="site?.slogan">{{ site.slogan }}</template>
          <template v-else>Good games. <span class="block text-primary">Better together.</span></template>
        </h1>
        <p class="mt-5 max-w-lg wrap-anywhere text-lg leading-relaxed text-base-content/80"
           :class="{ 'whitespace-pre-line': site?.description }">
          <template v-if="site?.description">{{ site.description }}</template>
          <template v-else>
            Bring your setup, meet the people behind the usernames, and play side by side.
            Whether you’re bringing a squad or coming solo, find your next match at the LAN.
          </template>
        </p>
        <NuxtLink to="/events" class="btn btn-primary mt-8">Explore LAN events</NuxtLink>
      </div>

      <FeaturedGamesCarousel
        v-if="site?.featuredEvent"
        :event-name="site.featuredEvent.name"
        :games="site.featuredEvent.games"
      />
      <div v-else-if="site?.logoUrl" class="grid min-h-52 place-items-center rounded-box border border-base-300 bg-base-100 p-8">
        <img :src="site.logoUrl" alt="" class="max-h-48 max-w-full object-contain" />
      </div>
    </div>
  </section>

  <section class="mx-auto max-w-6xl px-6 py-12" aria-labelledby="events-heading">
    <div class="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 id="events-heading" class="text-3xl font-bold">Find your next LAN</h2>
        <p class="mt-2 text-base-content/80">Check out the events and see where to join the action.</p>
      </div>
      <NuxtLink to="/events" class="btn btn-ghost">All events</NuxtLink>
    </div>
    <ul v-if="site?.events.length" class="grid gap-4 md:grid-cols-3">
      <li v-for="event in site.events" :key="event.id" class="card card-border bg-base-100">
        <div class="card-body">
          <img v-if="event.imageUrl" :src="event.imageUrl" alt="" class="mb-2 h-20 w-full object-contain object-left" loading="lazy" />
          <h3 class="card-title wrap-anywhere"><NuxtLink class="link link-hover" :to="`/events/${event.id}`">{{ event.name }}</NuxtLink></h3>
          <p v-if="event.description" class="line-clamp-3 wrap-anywhere text-base-content/80">{{ event.description }}</p>
          <EventVenuePrices :venue="event.venue" :prices="event.prices" :ticket-types="event.ticketTypes" class="mt-2" />
          <ul v-if="event.gameIcons.length" class="mt-2 flex flex-wrap gap-2" aria-label="Scheduled games">
            <li v-for="(icon, gameIndex) in event.gameIcons" :key="gameIndex">
              <img :src="icon.imageUrl" :alt="icon.name" :title="icon.name" class="size-9 rounded-md object-contain" loading="lazy" />
            </li>
          </ul>
        </div>
      </li>
    </ul>
    <p v-else class="rounded-box bg-base-200 p-5">Event details will appear here when they’re announced.</p>
  </section>

  <section class="border-t border-base-300 bg-base-200" aria-labelledby="faq-heading">
    <div class="mx-auto max-w-6xl px-6 py-12">
      <h2 id="faq-heading" class="text-3xl font-bold">Frequently asked questions</h2>
      <p class="mt-2 text-base-content/80">First time at a LAN? Here’s how to get ready.</p>

      <div class="mt-6 grid max-w-3xl gap-3">
        <details class="collapse collapse-arrow border border-base-300 bg-base-100">
          <summary class="collapse-title font-semibold">What should I bring?</summary>
          <div class="collapse-content text-base-content/80">
            <p>
              If you’re bringing a PC, pack your monitor, keyboard, mouse, headset, and the power, display,
              and Ethernet cables you need. For a laptop, don’t forget the charger and an Ethernet adapter
              if your laptop needs one.
            </p>
          </div>
        </details>
        <details class="collapse collapse-arrow border border-base-300 bg-base-100">
          <summary class="collapse-title font-semibold">Should I install games before I arrive?</summary>
          <div class="collapse-content text-base-content/80">
            <p>
              Unlike at some other LANs, installing games ahead of time isn’t needed here.
              <strong>LanNexus</strong> helps you find and install
              games from the event lineup, and <strong>LanCache</strong> serves cached Steam downloads over
              the local network.
            </p>
          </div>
        </details>
        <details class="collapse collapse-arrow border border-base-300 bg-base-100">
          <summary class="collapse-title font-semibold">Where can I see what’s planned?</summary>
          <div class="collapse-content text-base-content/80">
            <p>
              Pick a LAN from the <NuxtLink to="/events" class="link link-primary">Events page</NuxtLink> to see its
              activity timeline, including check-in, setup, and scheduled games.
            </p>
          </div>
        </details>
      </div>
    </div>
  </section>
</template>
