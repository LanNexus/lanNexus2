<script setup lang="ts">
import { computed } from 'vue';
import { Icon, addCollection } from '@iconify/vue';
import simpleIcons from '@iconify/json/json/simple-icons.json';

addCollection(simpleIcons);

const props = defineProps<{
  type: string;
}>();

const icon = computed(() => {
  const map: Record<string, { name: string; hex: string } | null> = {
    steam: { name: 'simple-icons:steam', hex: '#1b2838' },
    gog: { name: 'simple-icons:gogdotcom', hex: '#86328a' },
    epic: { name: 'simple-icons:epicgames', hex: '#313131' },
    itch: { name: 'simple-icons:itchdotio', hex: '#fa5c5c' },
    humble: { name: 'simple-icons:humblebundle', hex: '#cb2770' },
    origin: { name: 'simple-icons:origin', hex: '#f56c2c' },
    uplay: { name: 'simple-icons:ubisoft', hex: '#000000' },
    bethesda: { name: 'simple-icons:bethesda', hex: '#1a1a1a' },
    flashpoint: { name: 'simple-icons:flashpoint', hex: '#ff0000' },
  };
  return map[props.type.toLowerCase()] ?? null;
});
</script>

<template>
  <Icon
    v-if="icon"
    :icon="icon.name"
    class="w-5 h-5"
    :color="icon.hex"
    inline
  />
</template>
