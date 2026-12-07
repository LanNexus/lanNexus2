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
  --dp-background-color: var(--color-base-100);
  --dp-text-color: var(--color-base-content);
  --dp-hover-color: var(--color-base-300);
  --dp-hover-text-color: var(--color-base-content);
  --dp-hover-icon-color: color-mix(in oklch, var(--color-base-content) 60%, transparent);
  --dp-primary-color: var(--color-primary);
  --dp-primary-text-color: var(--color-primary-content);
  --dp-secondary-color: color-mix(in oklch, var(--color-base-content) 30%, transparent);
  --dp-border-color: color-mix(in oklch, var(--color-base-content) 20%, transparent);
  --dp-menu-border-color: color-mix(in oklch, var(--color-base-content) 20%, transparent);
  --dp-border-color-hover: color-mix(in oklch, var(--color-base-content) 40%, transparent);
  --dp-border-color-focus: var(--color-primary);
  --dp-disabled-color: var(--color-base-300);
  --dp-disabled-color-text: color-mix(in oklch, var(--color-base-content) 40%, transparent);
  --dp-scroll-bar-background: var(--color-base-200);
  --dp-scroll-bar-color: color-mix(in oklch, var(--color-base-content) 20%, transparent);
  --dp-success-color: var(--color-success);
  --dp-icon-color: color-mix(in oklch, var(--color-base-content) 60%, transparent);
  --dp-danger-color: var(--color-error);
  --dp-highlight-color: color-mix(in oklch, var(--color-primary) 20%, transparent);
  --dp-range-between-dates-background-color: color-mix(in oklch, var(--color-primary) 10%, transparent);
  --dp-range-between-dates-text-color: var(--color-base-content);
  --dp-range-between-border-color: color-mix(in oklch, var(--color-primary) 30%, transparent);
}
</style>
