<script setup lang="ts">
import { DEFAULT_SITE_NAME } from '#shared/catalog';

const { data: site } = await useCatalogSite();
const { data: account } = await useFetch('/api/identity/account');
useHead({
  titleTemplate: title => title && title !== DEFAULT_SITE_NAME ? `${title} | ${DEFAULT_SITE_NAME}` : DEFAULT_SITE_NAME,
  htmlAttrs: { 'data-theme': computed(() => account.value?.user?.themeMode === 'system' ? undefined : account.value?.user?.themeMode) },
});
useResponseHeader('Cache-Control').value = 'no-store';
</script>

<template>
  <div class="flex min-h-svh flex-col bg-base-100 text-base-content">
    <header class="border-b border-base-300">
      <div class="mx-auto flex max-w-6xl items-center px-4 py-3 sm:px-6">
        <NuxtLink
          class="inline-flex shrink-0 rounded-box focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
          to="/"
          aria-label="Home"
        >
          <img v-if="site?.logoUrl" :src="site.logoUrl" alt="" class="h-14 w-auto max-w-48 object-contain sm:h-20 sm:max-w-64" />
          <svg
            v-else
            aria-hidden="true"
            class="size-6 shrink-0 text-primary"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
          >
            <path
              d="M7 18h10a4 4 0 0 0 .7-7.9 6 6 0 0 0-11.5 1A3.5 3.5 0 0 0 7 18Z"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </NuxtLink>
        <NuxtLink v-if="account?.enabled" class="btn btn-ghost ml-auto" to="/account">
          {{ account.user ? 'My account' : 'Sign in' }}
        </NuxtLink>
      </div>
    </header>

    <main class="grow">
      <slot />
    </main>

    <footer class="border-t border-base-300 bg-base-200 px-6 py-5 text-center text-sm text-base-content/70">
      Powered by <span class="font-semibold text-base-content">LanNexus</span>
    </footer>
  </div>
</template>
