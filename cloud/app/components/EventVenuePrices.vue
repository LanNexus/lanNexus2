<script setup lang="ts">
import { ticketPriceLabel, type EventTicketType } from '#shared/catalog';

defineProps<{ venue?: string | null; prices?: string | null; ticketTypes?: EventTicketType[] }>();
</script>

<template>
  <dl v-if="venue || ticketTypes?.length || prices" class="grid gap-3 text-sm">
    <div v-if="venue">
      <dt class="font-semibold">Venue</dt>
      <dd class="wrap-anywhere whitespace-pre-wrap text-base-content/80">{{ venue }}</dd>
    </div>
    <div v-if="ticketTypes?.length || prices">
      <dt class="font-semibold">Tickets</dt>
      <dd v-if="ticketTypes?.length">
        <ul class="mt-1 space-y-2">
          <li v-for="(ticket, index) in ticketTypes" :key="index" class="wrap-anywhere">
            <span class="font-medium">{{ ticket.name }}</span>
            <span class="block text-base-content/80">{{ ticketPriceLabel(ticket) }}</span>
          </li>
        </ul>
      </dd>
      <dd v-else class="wrap-anywhere whitespace-pre-wrap text-base-content/80">{{ prices }}</dd>
    </div>
  </dl>
</template>
