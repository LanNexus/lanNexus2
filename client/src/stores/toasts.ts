import { defineStore } from 'pinia';
import { ref } from 'vue';

export type ToastType = 'error' | 'success' | 'info' | 'warning';

export interface ToastMessage {
  id: number;
  message: string;
  type: ToastType;
}

export const useToastsStore = defineStore('toasts', () => {
  const items = ref<ToastMessage[]>([]);
  let nextId = 1;

  function dismiss(id: number) {
    items.value = items.value.filter((item) => item.id !== id);
  }

  function show(message: string, type: ToastType = 'info', duration = 6000) {
    const id = nextId++;
    items.value.push({ id, message, type });
    if (duration > 0) window.setTimeout(() => dismiss(id), duration);
    return id;
  }

  return {
    items,
    show,
    error: (message: string, duration?: number) => show(message, 'error', duration),
    success: (message: string, duration?: number) => show(message, 'success', duration),
    info: (message: string, duration?: number) => show(message, 'info', duration),
    warning: (message: string, duration?: number) => show(message, 'warning', duration),
    dismiss,
  };
});
