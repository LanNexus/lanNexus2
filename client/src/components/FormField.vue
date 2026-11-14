<script setup lang="ts">
withDefaults(
  defineProps<{
    label: string;
    type?: string;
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
</script>

<template>
  <label class="form-control" :class="{ 'form-control-error': error }">
    <span class="label-text">{{ label }}</span>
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
      :class="{ 'textarea-error': error }"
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
      :class="{ 'select-error': error }"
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
      :value="modelValue"
      :required="required"
      :placeholder="placeholder"
      :autocomplete="autocomplete"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="error && id ? `${id}-error` : undefined"
      class="input input-bordered"
      :class="{ 'input-error': error }"
      @input="onInput"
    />
    <span v-if="error" :id="id ? `${id}-error` : undefined" class="label-text-alt text-error text-sm mt-1">{{ error }}</span>
  </label>
</template>
