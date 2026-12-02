<script setup lang="ts">
import { ticketPriceLabel, type EventTicketType, type ScheduledEvent } from '#shared/catalog';
import { MAX_TICKETS_PER_ORDER, type TicketOrderResult } from '#shared/ticket-orders';

const props = defineProps<{
  offer: NonNullable<ScheduledEvent['ticketOffer']>;
  ticketTypes: EventTicketType[];
  signedIn: boolean;
}>();

const quantities = ref<Array<number | string>>(props.ticketTypes.map(() => 0));
const selection = computed(() => quantities.value
  .map((quantity, index) => ({ index, quantity: Number(quantity) }))
  .filter(ticket => ticket.quantity > 0));
const total = computed(() => selection.value.reduce((count, ticket) => count + ticket.quantity, 0));
const result = ref<TicketOrderResult>();
const busy = ref(false);
const error = ref('');
const sessionExpired = ref(false);

async function reserve() {
  if (busy.value || total.value < 1 || total.value > MAX_TICKETS_PER_ORDER) return;
  busy.value = true;
  error.value = '';
  try {
    result.value = await $fetch('/api/ticket-orders', {
      method: 'POST',
      body: { ...props.offer, tickets: selection.value },
    });
  } catch (cause) {
    const failure = cause as { data?: { statusMessage?: string }; status?: number };
    sessionExpired.value = failure.status === 401;
    error.value = sessionExpired.value ? '' : failure.data?.statusMessage ?? 'Could not reserve tickets. Try again.';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="border-t border-base-300 px-5 py-5 sm:px-7">
    <h3 class="mb-2 text-lg font-bold">Reserve tickets</h3>
    <div v-if="!signedIn || sessionExpired">
      <NuxtLink class="btn btn-primary" to="/account">Sign in to reserve tickets</NuxtLink>
    </div>
    <div v-else-if="result">
      <p class="alert alert-success" role="status">
        {{ result.created ? 'Tickets reserved.' : 'You already have a reservation for this event.' }}
        <NuxtLink class="link" to="/orders">View my orders</NuxtLink>
      </p>
      <ul class="mt-2 list-inside list-disc">
        <li v-for="(ticket, index) in result.order.tickets" :key="index">{{ ticket.quantity }} × {{ ticket.name }}</li>
      </ul>
    </div>
    <form v-else class="max-w-lg space-y-3" @submit.prevent="reserve">
      <p class="text-sm text-base-content/80">One reservation per account, up to {{ MAX_TICKETS_PER_ORDER }} tickets. No payment is collected online.</p>
      <fieldset class="space-y-2" :disabled="busy">
        <legend class="sr-only">Ticket quantities</legend>
        <label v-for="(ticket, index) in ticketTypes" :key="index" class="flex items-center justify-between gap-4">
          <span class="min-w-0 wrap-anywhere">
            <span class="font-medium">{{ ticket.name }}</span>
            <span class="block text-sm text-base-content/80">{{ ticketPriceLabel(ticket) }}</span>
          </span>
          <input v-model.number="quantities[index]" type="number" min="0" :max="MAX_TICKETS_PER_ORDER" step="1"
            class="input w-24 shrink-0" :aria-label="`Quantity for ${ticket.name}`">
        </label>
      </fieldset>
      <p v-if="total > MAX_TICKETS_PER_ORDER" class="text-sm text-error" role="alert">Choose at most {{ MAX_TICKETS_PER_ORDER }} tickets in total.</p>
      <p v-if="error" class="alert alert-error" role="alert">{{ error }}</p>
      <button class="btn btn-primary" :disabled="busy || total < 1 || total > MAX_TICKETS_PER_ORDER">
        {{ busy ? 'Reserving…' : 'Reserve tickets' }}
      </button>
    </form>
  </div>
</template>
