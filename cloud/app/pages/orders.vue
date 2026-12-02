<script setup lang="ts">
import { ticketPriceLabel } from '#shared/catalog';

useSeoMeta({ title: 'My ticket orders' });
useResponseHeader('Cache-Control').value = 'no-store';
const { data, error, refresh } = await useFetch('/api/ticket-orders');

// A direct navigation from another site may omit the Strict session cookie.
onMounted(() => {
  if (error.value?.statusCode === 401) void refresh();
});
</script>

<template>
  <section class="mx-auto max-w-3xl space-y-5 px-6 py-10 sm:py-14" aria-labelledby="orders-heading">
    <NuxtLink class="link" to="/events">Back to events</NuxtLink>
    <h1 id="orders-heading" class="text-3xl font-bold">My ticket orders</h1>
    <p v-if="error?.statusCode === 401">
      <NuxtLink class="btn btn-primary" to="/account">Sign in to see your orders</NuxtLink>
    </p>
    <p v-else-if="error?.statusCode === 404" class="alert">Cloud accounts are unavailable.</p>
    <p v-else-if="error" class="alert alert-error" role="alert">Could not load your ticket orders.</p>
    <p v-else-if="data && !data.items.length" class="alert">You don’t have any ticket reservations yet.</p>
    <ul v-else-if="data" class="space-y-4">
      <li v-for="order in data.items" :key="order.id" class="rounded-box border border-base-300 p-5">
        <h2 class="text-xl font-bold wrap-anywhere">{{ order.eventName }}</h2>
        <p v-if="order.eventStartDate" class="mt-1 text-sm text-base-content/80">
          Event starts <NuxtTime :datetime="order.eventStartDate" locale="en" time-zone="UTC" date-style="medium" time-style="short" /> UTC
        </p>
        <ul class="my-3 space-y-2">
          <li v-for="(ticket, index) in order.tickets" :key="index" class="wrap-anywhere">
            <span class="font-medium">{{ ticket.quantity }} × {{ ticket.name }}</span>
            <span class="block text-sm text-base-content/80">{{ ticketPriceLabel(ticket) }}</span>
          </li>
        </ul>
        <p class="text-sm">Reserved · No online payment collected</p>
        <p class="text-sm text-base-content/80">
          <NuxtTime :datetime="order.createdAt" locale="en" time-zone="UTC" date-style="medium" time-style="short" /> UTC
          · Order <span class="break-all">{{ order.id }}</span>
        </p>
      </li>
    </ul>
  </section>
</template>
