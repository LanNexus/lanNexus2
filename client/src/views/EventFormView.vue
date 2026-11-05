<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { storeToRefs } from 'pinia';
import { useEventsStore } from '../stores/events';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import DatePickerField from '../components/DatePickerField.vue';

const router = useRouter();
const route = useRoute();
const store = useEventsStore();
const { current } = storeToRefs(store);

const isEdit = computed(() => route.name === 'event-edit');
const formError = ref('');
const loading = ref(false);

const form = ref({
  name: '',
  description: '',
  startDate: '',
  endDate: '',
});

function toLocalDatetime(dateStr: string): string {
  if (!dateStr) return '';
  // API returns "YYYY-MM-DD HH:MM:SS" or ISO strings — normalize to "YYYY-MM-DDTHH:MM"
  const normalized = dateStr.replace(' ', 'T').slice(0, 16);
  const d = new Date(normalized);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function save() {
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

  const payload = {
    name: form.value.name,
    description: form.value.description || null,
    startDate: form.value.startDate,
    endDate: form.value.endDate,
  };

  try {
    if (isEdit.value && current.value) {
      await store.updateEvent(current.value.id, payload);
      router.push(`/events/${current.value.id}`);
    } else {
      const event = await store.createEvent(payload);
      router.push(`/events/${event.id}`);
    }
  } catch {
    formError.value = 'Failed to save event. Please try again.';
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
        startDate: toLocalDatetime(event.startDate),
        endDate: toLocalDatetime(event.endDate),
      };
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
          <button class="btn btn-primary" @click="save">
            {{ isEdit ? 'Save Changes' : 'Create Event' }}
          </button>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
