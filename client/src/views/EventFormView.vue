<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import axios from 'axios';
import { useEventsStore } from '../stores/events';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import DatePickerField from '../components/DatePickerField.vue';
import type { EventTicketType } from '../api/events';

const router = useRouter();
const route = useRoute();
const store = useEventsStore();

const isEdit = computed(() => route.name === 'event-edit');
const formError = ref('');
const loading = ref(false);
const saving = ref(false);
const eventLoaded = ref(false);
const savedLogo = ref<string | null>(null);
const logoFile = ref<File>();
const logoPreview = ref<string>();
const logoRemoved = ref(false);
const displayedLogo = computed(() => logoPreview.value ?? (logoRemoved.value ? null : savedLogo.value));
const originalDates = ref<{ startDate: string; endDate: string }>();
const MAX_TICKET_TYPES = 20;
const pricingOptions = [
  { value: 'fixed', label: 'Fixed price' },
  { value: 'pay-what-you-want', label: 'Pay what you want' },
];
const tickets = ref<Array<Omit<EventTicketType, 'price'> & { key: number; price: string }>>([]);
const savedTickets = ref<EventTicketType[]>([]);
const legacyPrices = ref<string | null>(null);
const removeLegacyPrices = ref(false);
const ticketFields = ref<HTMLFieldSetElement>();
let nextTicketKey = 0;

const form = ref({
  name: '',
  description: '',
  venue: '',
  startDate: '',
  endDate: '',
});

function addTicket() {
  tickets.value.push({ key: nextTicketKey++, name: '', pricing: 'fixed', price: '' });
}

function toLocalDatetime(dateStr: string): string {
  if (!dateStr) return '';
  const d = new Date(dateStr.replace(' ', 'T'));
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function clearLogoPreview() {
  logoPreview.value = undefined;
  logoFile.value = undefined;
}

function selectLogo(event: globalThis.Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    formError.value = 'Event logos must be 5 MiB or smaller.';
    return;
  }
  clearLogoPreview();
  formError.value = '';
  logoFile.value = file;
  logoRemoved.value = false;
  const reader = new FileReader();
  reader.onload = () => {
    if (logoFile.value === file) logoPreview.value = String(reader.result);
  };
  reader.onerror = () => {
    if (logoFile.value !== file) return;
    clearLogoPreview();
    formError.value = 'Could not read the selected logo.';
  };
  reader.readAsDataURL(file);
}

function removeLogo() {
  clearLogoPreview();
  logoRemoved.value = true;
}

async function save() {
  if (saving.value || (isEdit.value && !eventLoaded.value)) return;
  formError.value = '';

  if (!form.value.name.trim()) {
    formError.value = 'Name is required';
    return;
  }
  if (!form.value.startDate) {
    formError.value = 'Start date is required';
    return;
  }
  if (!form.value.endDate) {
    formError.value = 'End date is required';
    return;
  }
  if (form.value.endDate < form.value.startDate) {
    formError.value = 'End date must be on or after start date';
    return;
  }

  const invalidPrice = ticketFields.value?.querySelector<HTMLInputElement>('input[type="number"]:invalid');
  if (invalidPrice) {
    invalidPrice.reportValidity();
    return;
  }

  const ticketTypes = tickets.value.map(({ name, pricing, price }) => ({
    name: name.trim(), pricing, price: price.replaceAll('$', '').trim() || null,
  }));
  if (ticketTypes.some(ticket => !ticket.name || (ticket.pricing === 'fixed' && !ticket.price))) {
    formError.value = 'Give every ticket a name and enter a price for each fixed-price ticket.';
    return;
  }
  const ticketsChanged = ticketTypes.length !== savedTickets.value.length || ticketTypes.some((ticket, index) => {
    const saved = savedTickets.value[index];
    return ticket.name !== saved?.name || ticket.pricing !== saved.pricing || ticket.price !== saved.price;
  });

  const payload = {
    name: form.value.name,
    description: form.value.description || null,
    venue: form.value.venue.trim() || null,
    ticketTypes: !isEdit.value || ticketsChanged || removeLegacyPrices.value ? ticketTypes : undefined,
    startDate: new Date(form.value.startDate).toISOString(),
    endDate: new Date(form.value.endDate).toISOString(),
  };

  saving.value = true;
  try {
    const event = isEdit.value
      ? await store.updateEvent(String(route.params.id), {
        ...payload,
        startDate: form.value.startDate === originalDates.value?.startDate ? undefined : payload.startDate,
        endDate: form.value.endDate === originalDates.value?.endDate ? undefined : payload.endDate,
        ...(logoRemoved.value && savedLogo.value ? { logoUrl: null } : {}),
      }, logoFile.value)
      : await store.createEvent(payload, logoFile.value);
    await router.push(`/events/${event.id}`);
  } catch (error) {
    formError.value = axios.isAxiosError(error) && typeof error.response?.data?.message === 'string'
      ? error.response.data.message
      : 'Failed to save event. Please try again.';
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  if (isEdit.value) {
    loading.value = true;
    const id = route.params.id as string;
    const event = await store.fetchEvent(id);
    if (event) {
      form.value = {
        name: event.name,
        description: event.description ?? '',
        venue: event.venue ?? '',
        startDate: toLocalDatetime(event.startDate),
        endDate: toLocalDatetime(event.endDate),
      };
      savedTickets.value = event.ticketTypes ?? [];
      tickets.value = savedTickets.value.map(ticket => ({ ...ticket, key: nextTicketKey++, price: ticket.price ?? '' }));
      legacyPrices.value = savedTickets.value.length ? null : event.prices;
      originalDates.value = { startDate: form.value.startDate, endDate: form.value.endDate };
      savedLogo.value = event.logoUrl;
      eventLoaded.value = true;
    } else {
      formError.value = 'Event not found.';
    }
    loading.value = false;
  }
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>{{ isEdit ? 'Edit Event' : 'New Event' }}</template>

    <template #actions>
      <router-link :to="isEdit ? `/events/${route.params.id}` : '/events'" class="btn btn-sm btn-ghost">
        Cancel
      </router-link>
    </template>

    <div v-if="formError" class="alert alert-error text-sm py-2 mb-4">
      {{ formError }}
    </div>

    <div class="card bg-base-100 shadow-md max-w-2xl">
      <div class="card-body space-y-4">
        <FormField
          v-model="form.name"
          label="Name"
          id="event-name"
          name="name"
          placeholder="e.g. Summer LAN 2024"
          required
        />

        <FormField
          v-model="form.description"
          label="Description"
          id="event-description"
          name="description"
          variant="textarea"
          :rows="4"
        />

        <FormField
          v-model="form.venue"
          label="Venue (optional)"
          id="event-venue"
          name="venue"
          variant="textarea"
          :rows="2"
          placeholder="Venue name and address"
        />

        <fieldset ref="ticketFields" class="space-y-3" :disabled="saving">
          <legend class="label-text mb-2">Ticket types (optional)</legend>
          <div v-if="legacyPrices && !removeLegacyPrices" class="rounded-box border border-base-300 p-3 text-sm">
            <p class="font-medium">Existing prices</p>
            <p class="whitespace-pre-wrap break-words">{{ legacyPrices }}</p>
            <p class="mt-1 opacity-70">Saving new ticket types replaces this text.</p>
            <button type="button" class="btn btn-ghost btn-sm mt-1" @click="removeLegacyPrices = true">Remove prices</button>
          </div>

          <div v-for="(ticket, index) in tickets" :key="ticket.key" class="space-y-2 rounded-box border border-base-300 p-3">
            <FormField
              :id="`ticket-name-${ticket.key}`"
              v-model="ticket.name"
              label="Ticket name"
              placeholder="e.g. General admission"
              required
            />
            <div class="grid gap-3 sm:grid-cols-2">
              <FormField
                :id="`ticket-pricing-${ticket.key}`"
                v-model="ticket.pricing"
                variant="select"
                label="Pricing"
                :options="pricingOptions"
              />
              <div>
                <FormField
                  :id="`ticket-price-${ticket.key}`"
                  v-model="ticket.price"
                  :type="ticket.pricing === 'fixed' ? 'text' : 'number'"
                  :min="ticket.pricing === 'fixed' ? undefined : 0"
                  :step="ticket.pricing === 'fixed' ? undefined : 'any'"
                  :label="ticket.pricing === 'fixed' ? 'Price' : 'Suggested price (optional)'"
                  :placeholder="ticket.pricing === 'fixed' ? 'e.g. 20 or Free' : '0'"
                  :required="ticket.pricing === 'fixed'"
                />
                <p v-if="ticket.pricing === 'pay-what-you-want'" class="mt-1 text-xs opacity-70">Blank or 0 means free.</p>
              </div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" @click="tickets.splice(index, 1)">Remove ticket type</button>
          </div>

          <button type="button" class="btn btn-outline btn-sm" :disabled="tickets.length >= MAX_TICKET_TYPES" @click="addTicket">
            Add ticket type
          </button>
        </fieldset>

        <div class="form-control">
          <label for="event-logo" class="label"><span class="label-text">Event logo (optional)</span></label>
          <div v-if="displayedLogo" class="mb-3 flex items-center gap-3">
            <img :src="displayedLogo" alt="Event logo preview" class="h-20 max-w-56 object-contain" />
            <button type="button" class="btn btn-sm btn-ghost" :disabled="saving" @click="removeLogo">
              Remove logo
            </button>
          </div>
          <input
            id="event-logo"
            type="file"
            class="file-input file-input-bordered w-full"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg"
            aria-describedby="event-logo-help"
            :disabled="saving"
            @change="selectLogo"
          />
          <p id="event-logo-help" class="mt-1 text-xs opacity-70">PNG, JPEG, WebP, GIF, or SVG up to 5 MiB. SVGs are converted to PNG.</p>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <DatePickerField
            v-model="form.startDate"
            label="Start Date"
            id="event-start"
            name="startDate"
            :enable-time="true"
            required
          />
          <DatePickerField
            v-model="form.endDate"
            label="End Date"
            id="event-end"
            name="endDate"
            :enable-time="true"
            :min-date="form.startDate ? new Date(form.startDate) : undefined"
            required
          />
        </div>

        <div class="card-actions justify-end mt-4">
          <router-link :to="isEdit ? `/events/${route.params.id}` : '/events'" class="btn btn-ghost">
            Cancel
          </router-link>
          <button class="btn btn-primary" :disabled="saving || (isEdit && !eventLoaded)" @click="save">
            {{ isEdit ? 'Save Changes' : 'Create Event' }}
          </button>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
