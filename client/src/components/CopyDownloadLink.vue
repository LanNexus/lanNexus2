<script setup lang="ts">
import { onUnmounted, ref } from 'vue';
import { Check, Link } from 'lucide-vue-next';

const props = defineProps<{ downloadUrl: string; name: string }>();
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

function copyOnHttp(url: string) {
  // The Clipboard API is unavailable on ordinary HTTP LAN addresses.
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.value = url;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(field);
  try {
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus();
  }
}

async function copyLink() {
  const url = new URL(props.downloadUrl, window.location.origin).href;
  let success = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      success = true;
    } catch {
      // Try the same fallback used on HTTP if clipboard access is denied.
    }
  }
  if (disposed) return;
  if (!success && !copyOnHttp(url)) {
    window.prompt('Copy this direct download link:', url);
    return;
  }
  copied.value = true;
  clearTimeout(resetTimer);
  resetTimer = setTimeout(() => { copied.value = false; }, 2000);
}

onUnmounted(() => {
  disposed = true;
  clearTimeout(resetTimer);
});
</script>

<template>
  <button type="button" class="btn btn-ghost btn-sm" :aria-label="`Copy download link for ${name}`" @click="copyLink">
    <Check v-if="copied" class="size-4" aria-hidden="true" />
    <Link v-else class="size-4" aria-hidden="true" />
    {{ copied ? 'Copied' : 'Copy link' }}
  </button>
  <span class="sr-only" role="status">{{ copied ? `Download link copied for ${name}` : '' }}</span>
</template>
