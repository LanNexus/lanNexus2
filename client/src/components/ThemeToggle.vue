<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@iconify/vue';
import { useThemeStore } from '../stores/theme';
import type { ThemeMode } from '../stores/theme';

const theme = useThemeStore();

const icon = computed(() => {
  if (theme.mode === 'dark') return 'mdi:moon-waning-crescent';
  if (theme.mode === 'light') return 'mdi:white-balance-sunny';
  return 'mdi:brightness-auto';
});

const ariaLabel = computed(() => `Theme: ${theme.mode}. Click to change.`);

const modeIcons: Record<ThemeMode, string> = {
  light: 'mdi:white-balance-sunny',
  dark: 'mdi:moon-waning-crescent',
  system: 'mdi:brightness-auto',
};

function selectMode(mode: ThemeMode) {
  theme.setMode(mode);
}
</script>

<template>
  <div class="dropdown dropdown-end">
    <button
      tabindex="0"
      role="button"
      class="btn btn-ghost btn-sm"
      :aria-label="ariaLabel"
      :title="`Theme: ${theme.mode}`"
    >
      <Icon :icon="icon" class="w-5 h-5" />
    </button>
    <ul
      tabindex="0"
      class="dropdown-content menu bg-base-100 rounded-box z-10 mt-2 w-40 p-2 shadow"
    >
      <li>
        <button
          class="btn btn-ghost btn-sm w-full justify-start gap-2"
          :class="{ 'btn-active': theme.mode === 'light' }"
          @click="selectMode('light')"
        >
          <Icon :icon="modeIcons.light" class="w-4 h-4" />
          Light
        </button>
      </li>
      <li>
        <button
          class="btn btn-ghost btn-sm w-full justify-start gap-2"
          :class="{ 'btn-active': theme.mode === 'dark' }"
          @click="selectMode('dark')"
        >
          <Icon :icon="modeIcons.dark" class="w-4 h-4" />
          Dark
        </button>
      </li>
      <li>
        <button
          class="btn btn-ghost btn-sm w-full justify-start gap-2"
          :class="{ 'btn-active': theme.mode === 'system' }"
          @click="selectMode('system')"
        >
          <Icon :icon="modeIcons.system" class="w-4 h-4" />
          System
        </button>
      </li>
    </ul>
  </div>
</template>
