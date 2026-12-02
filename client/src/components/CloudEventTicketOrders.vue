<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { isAxiosError } from 'axios';
import { listCloudEventTicketOrders, syncCloudEventTicketOrders, type CloudEventTicketOrders } from '../api/events';

const props = defineProps<{ eventId: string }>();
const orders = ref<CloudEventTicketOrders>();
const loading = ref(false);
const syncing = ref(false);
const error = ref('');

async function loadOrders(page = 1) {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    const result = await listCloudEventTicketOrders(props.eventId, page);
    orders.value = page > 1 && page > result.meta.totalPages
      ? await listCloudEventTicketOrders(props.eventId, Math.max(result.meta.totalPages, 1))
      : result;
  } catch (cause) {
    const response = isAxiosError<{ message?: string }>(cause) ? cause.response : undefined;
    if (response?.status === 401) {
      error.value = 'Sign in to the LAN server again to see ticket orders.';
    } else if (response?.status === 503 && response.data?.message) {
      error.value = response.data.message;
    } else {
      error.value = 'Could not load the local copy of ticket orders.';
    }
  } finally {
    loading.value = false;
  }
}

async function syncOrders() {
  if (loading.value || syncing.value) return;
  syncing.value = true;
  error.value = '';
  try {
    await syncCloudEventTicketOrders(props.eventId);
    await loadOrders();
  } catch (cause) {
    error.value = (isAxiosError<{ message?: string }>(cause) ? cause.response?.data?.message : undefined)
      ?? 'Could not sync Cloud tickets.';
  } finally {
    syncing.value = false;
  }
}

onMounted(() => loadOrders());
</script>

<template>
  <section class="card bg-base-100 shadow-md" aria-labelledby="cloud-ticket-orders-heading">
    <div class="card-body">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="cloud-ticket-orders-heading" class="text-lg font-semibold">Cloud ticket orders</h2>
        <button v-if="orders?.configured" class="btn btn-primary btn-sm" :disabled="loading || syncing" @click="syncOrders">
          {{ syncing ? 'Syncing…' : 'Sync Cloud tickets' }}
        </button>
      </div>
      <p v-if="error" class="alert alert-error text-sm" role="alert">{{ error }}</p>
      <p v-if="loading && !orders" class="text-sm" role="status">Loading orders…</p>
      <button v-if="error && !orders && !loading" class="btn btn-ghost btn-sm self-start" @click="loadOrders()">Retry</button>

      <template v-if="orders">
        <p v-if="!orders.configured" class="text-sm opacity-70">Set up the connection in Admin &gt; Cloud to sync tickets.</p>
        <p v-if="orders.syncedAt" class="text-sm opacity-70">
          Last synced {{ new Date(orders.syncedAt).toLocaleString() }} · {{ orders.meta.total }} orders
        </p>
        <p v-else-if="orders.configured" class="text-sm opacity-70">Tickets have not been synced for this event yet.</p>
        <p v-if="orders.syncedAt && !orders.items.length" class="text-sm opacity-70">No orders in the last sync.</p>
        <ul v-if="orders.items.length" class="divide-y divide-base-300">
          <li v-for="order in orders.items" :key="order.id" class="space-y-1 py-3">
            <p class="break-words font-semibold">{{ order.displayName }} <span class="text-sm font-normal opacity-70">(@{{ order.username }})</span></p>
            <ul class="space-y-1 text-sm">
              <li v-for="(ticket, index) in order.tickets" :key="index" class="break-words">{{ ticket.quantity }} × {{ ticket.name }}</li>
            </ul>
            <p class="break-all text-xs opacity-70">Order {{ order.id }} · {{ new Date(order.createdAt).toLocaleString() }}</p>
          </li>
        </ul>
        <div v-if="orders.meta.totalPages > 1" class="flex items-center gap-3 text-sm">
          <button class="btn btn-sm" :disabled="loading || syncing || orders.meta.page <= 1" @click="loadOrders(orders.meta.page - 1)">Previous</button>
          <span>Page {{ orders.meta.page }} of {{ orders.meta.totalPages }}</span>
          <button class="btn btn-sm" :disabled="loading || syncing || orders.meta.page >= orders.meta.totalPages" @click="loadOrders(orders.meta.page + 1)">Next</button>
        </div>
      </template>
    </div>
  </section>
</template>
