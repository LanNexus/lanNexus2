<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { VueDatePicker } from '@vuepic/vue-datepicker';

const props = withDefaults(
  defineProps<{
    label: string;
    modelValue: string;
    id?: string;
    name?: string;
    required?: boolean;
    minDate?: Date;
    maxDate?: Date;
    error?: string;
    enableTime?: boolean;
  }>(),
  {
    required: false,
    error: undefined,
    enableTime: false,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string];
}>();

const pad = (n: number) => String(n).padStart(2, '0');

function dateToStr(date: Date): string {
  if (props.enableTime) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function strToDate(str: string): Date | null {
  if (!str) return null;
  if (props.enableTime) return new Date(str);
  return new Date(str.slice(0, 10) + 'T00:00:00');
}

const dateValue = computed<Date | null>({
  get() {
    return strToDate(props.modelValue);
  },
  set(val: Date | null) {
    if (!val) {
      emit('update:modelValue', '');
      return;
    }
    emit('update:modelValue', dateToStr(val));
  },
});

const dark = ref(document.documentElement.getAttribute('data-theme') === 'dark');

let observer: MutationObserver | undefined;

onMounted(() => {
  observer = new MutationObserver(() => {
    dark.value = document.documentElement.getAttribute('data-theme') === 'dark';
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});

onUnmounted(() => {
  observer?.disconnect();
});

function formatPreview(date: Date): string {
  if (props.enableTime) {
    return date.toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}
</script>

<template>
  <label class="form-control" :class="{ 'form-control-error': error }">
    <span class="label-text">
      {{ label }}
      <span v-if="required" class="text-error">*</span>
    </span>
    <VueDatePicker
      v-model="dateValue"
      :dark="dark"
      :min-date="minDate"
      :max-date="maxDate"
      :enable-time-picker="enableTime"
      :format="formatPreview"
      :preview-format="formatPreview"
      :clearable="false"
      :auto-apply="true"
      :required="required"
      :enable-min-max-navigation="true"
      :uid="id || name || undefined"
      :placeholder="enableTime ? 'Select date and time' : 'Select date'"
    />
    <span v-if="error" class="label-text-alt text-error text-sm mt-1">{{ error }}</span>
  </label>
</template>

<style>
/* Map daisyUI theme tokens to datepicker CSS variables */
.dp--theme-light,
.dp--theme-dark {
  --dp-background-color: oklch(var(--b1) / 1);
  --dp-text-color: oklch(var(--bc) / 1);
  --dp-hover-color: oklch(var(--b3) / 1);
  --dp-hover-text-color: oklch(var(--bc) / 1);
  --dp-hover-icon-color: oklch(var(--bc) / 0.6);
  --dp-primary-color: oklch(var(--p) / 1);
  --dp-primary-text-color: oklch(var(--pc) / 1);
  --dp-secondary-color: oklch(var(--bc) / 0.3);
  --dp-border-color: oklch(var(--bc) / 0.2);
  --dp-menu-border-color: oklch(var(--bc) / 0.2);
  --dp-border-color-hover: oklch(var(--bc) / 0.4);
  --dp-border-color-focus: oklch(var(--p) / 1);
  --dp-disabled-color: oklch(var(--b3) / 1);
  --dp-disabled-color-text: oklch(var(--bc) / 0.4);
  --dp-scroll-bar-background: oklch(var(--b2) / 1);
  --dp-scroll-bar-color: oklch(var(--bc) / 0.2);
  --dp-success-color: oklch(var(--suc) / 1);
  --dp-icon-color: oklch(var(--bc) / 0.6);
  --dp-danger-color: oklch(var(--er) / 1);
  --dp-highlight-color: oklch(var(--p) / 0.2);
  --dp-range-between-dates-background-color: oklch(var(--p) / 0.1);
  --dp-range-between-dates-text-color: oklch(var(--bc) / 1);
  --dp-range-between-border-color: oklch(var(--p) / 0.3);
}
</style>
