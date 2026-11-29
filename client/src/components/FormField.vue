<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    label: string;
    type?: string;
    step?: string | number;
    min?: string | number;
    horizontal?: boolean;
    modelValue: string | number;
    required?: boolean;
    placeholder?: string;
    autocomplete?: string;
    rows?: number;
    variant?: 'input' | 'textarea' | 'select';
    id?: string;
    name?: string;
    options?: { value: string; label: string }[];
    error?: string;
  }>(),
  {
    type: 'text',
    required: false,
    variant: 'input',
    error: undefined,
  }
);

const emit = defineEmits<{
  'update:modelValue': [value: string | number];
}>();

function onInput(event: Event) {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  emit('update:modelValue', target.value);
}

function preventNonNumericText(event: InputEvent | ClipboardEvent | DragEvent) {
  if (props.type !== 'number') return;
  const text = 'clipboardData' in event ? event.clipboardData?.getData('text/plain')
    : 'inputType' in event ? event.data ?? event.dataTransfer?.getData('text/plain')
      : event.dataTransfer?.getData('text/plain');
  if (!text) return;
  if ('inputType' in event && event.inputType === 'insertText' && text.length === 1) {
    const input = event.currentTarget as HTMLInputElement;
    if (/[^0-9.eE+-]/.test(text) || (/^[eE]$/.test(text) && !input.value)) event.preventDefault();
  } else if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text) || !Number.isFinite(Number(text))) {
    event.preventDefault();
  }
}
</script>

<template>
  <label
    :class="{
      'form-control': !horizontal,
      'form-control-error': error,
      'grid min-w-0 grid-cols-[minmax(0,min(36%,11rem))_minmax(0,1fr)] items-start gap-x-4': horizontal,
    }"
  >
    <span class="label-text" :class="{ 'break-words pt-3': horizontal }">{{ label }}</span>
    <textarea
      v-if="variant === 'textarea'"
      :id="id"
      :name="name"
      :value="modelValue"
      :required="required"
      :placeholder="placeholder"
      :rows="rows"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="error && id ? `${id}-error` : undefined"
      class="textarea textarea-bordered"
      :class="{ 'textarea-error': error, 'min-w-0 w-full': horizontal }"
      @input="onInput"
    />
    <select
      v-else-if="variant === 'select'"
      :id="id"
      :name="name"
      :value="modelValue"
      :required="required"
      class="select select-bordered"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="error && id ? `${id}-error` : undefined"
      :class="{ 'select-error': error, 'min-w-0 w-full': horizontal }"
      @change="onInput"
    >
      <option v-for="opt in (options || [])" :key="opt.value" :value="opt.value">
        {{ opt.label }}
      </option>
    </select>
    <input
      v-else
      :id="id"
      :name="name"
      :type="type"
      :step="step"
      :min="min"
      :value="modelValue"
      :required="required"
      :placeholder="placeholder"
      :autocomplete="autocomplete"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="error && id ? `${id}-error` : undefined"
      class="input input-bordered"
      :class="{ 'input-error': error, 'min-w-0 w-full': horizontal }"
      @beforeinput="preventNonNumericText"
      @paste="preventNonNumericText"
      @drop="preventNonNumericText"
      @input="onInput"
    />
    <span
      v-if="error"
      :id="id ? `${id}-error` : undefined"
      class="label-text-alt text-error text-sm mt-1"
      :class="{ 'col-start-2': horizontal }"
    >{{ error }}</span>
  </label>
</template>
