import { defineStore } from 'pinia';
import { ref, watch } from 'vue';

export type ThemeMode = 'light' | 'dark' | 'system';

function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;

  if (mode === 'system') {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
  } else {
    root.setAttribute('data-theme', mode);
  }
}

export const useThemeStore = defineStore('theme', () => {
  const mode = ref<ThemeMode>('system');
  const initialized = ref(false);

  // Apply on init (will be synced from DB on load)
  applyTheme(mode.value);

  // Listen for system preference changes
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', () => {
    if (mode.value === 'system') {
      applyTheme('system');
    }
  });

  // Apply on change (persisted via backend through AccountView)
  watch(mode, (newMode) => {
    if (initialized.value) {
      applyTheme(newMode);
    }
  });

  function setMode(newMode: ThemeMode) {
    mode.value = newMode;
  }

  function initFromUser(themeMode: string | undefined) {
    if (themeMode === 'light' || themeMode === 'dark' || themeMode === 'system') {
      mode.value = themeMode;
    } else {
      mode.value = 'system';
    }
    applyTheme(mode.value);
    initialized.value = true;
  }

  return { mode, setMode, initFromUser, initialized };
});
