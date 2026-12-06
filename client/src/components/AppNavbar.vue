<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import { ChevronDown, CircleUser, LogIn, LogOut, Menu } from 'lucide-vue-next';
import { getAvatarUrl } from '../api/avatars';
import { getBrandingLogo } from '../api/admin';
import { adminPages, navItems } from '../config/navigation';
import { visibleNavigationCount } from '../utils/navigation-overflow';
import brandLogo from '../assets/logo.svg';

const auth = useAuthStore();
const { user } = storeToRefs(auth);
const router = useRouter();
const route = useRoute();

const brandingLogoUrl = ref<string | null>(null);
const navbar = ref<HTMLElement | null>(null);
const branding = ref<HTMLElement | null>(null);
const linkMeasurements = ref<HTMLElement | null>(null);
const desktopControls = ref<HTMLElement | null>(null);
const mobileMenu = ref<HTMLDetailsElement | null>(null);
const overflowMenu = ref<HTMLDetailsElement | null>(null);
const visibleLinkCount = ref(0);
let resizeObserver: ResizeObserver | undefined;

function updateNavigationLayout() {
  if (!navbar.value || !branding.value || !linkMeasurements.value || !desktopControls.value) return;
  const measurements = Array.from(linkMeasurements.value.children) as HTMLElement[];
  const moreButton = measurements.pop();
  if (!moreButton || !moreButton.getBoundingClientRect().width) {
    if (overflowMenu.value) overflowMenu.value.open = false;
    return;
  }
  if (mobileMenu.value) mobileMenu.value.open = false;
  const styles = getComputedStyle(navbar.value);
  const gap = parseFloat(styles.columnGap);
  const available = navbar.value.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight)
    - branding.value.getBoundingClientRect().width - desktopControls.value.getBoundingClientRect().width - gap * 2;
  const widths = measurements.map((element) => element.getBoundingClientRect().width);
  visibleLinkCount.value = visibleNavigationCount(widths, available, moreButton.getBoundingClientRect().width, gap);
  if (visibleLinkCount.value === widths.length) {
    if (overflowMenu.value) overflowMenu.value.open = false;
  }
}

function closeMenus(event: Event) {
  for (const menu of [mobileMenu.value, overflowMenu.value]) {
    if (menu && !menu.contains(event.target as Node)) menu.open = false;
  }
}

function closeMenuWithFocus(menu: HTMLDetailsElement | null) {
  if (!menu) return;
  menu.open = false;
  menu.querySelector('summary')?.focus();
}

onMounted(async () => {
  resizeObserver = new ResizeObserver(updateNavigationLayout);
  for (const element of [navbar.value, branding.value, linkMeasurements.value, desktopControls.value]) {
    if (element) resizeObserver.observe(element);
  }
  updateNavigationLayout();
  document.addEventListener('pointerdown', closeMenus);
  try {
    brandingLogoUrl.value = (await getBrandingLogo()).logoUrl;
  } catch {
    // Branding is optional; ignore fetch failures.
  }
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  document.removeEventListener('pointerdown', closeMenus);
});

watch(() => route.fullPath, () => {
  if (mobileMenu.value) mobileMenu.value.open = false;
  if (overflowMenu.value) overflowMenu.value.open = false;
});

// Desktop left links exclude the right-aligned items.
const publicLinks = computed(
  () => navItems.filter((item) => item.nav && !item.admin && item.align !== 'right'),
);
// Mobile keeps the natural nav order, including right-aligned items.
const mobileLinks = computed(() => navItems.filter((item) => item.nav && !item.admin));
// Right-aligned desktop links (Dashboard).
const rightLinks = computed(
  () => navItems.filter((item) => item.nav && !item.admin && item.align === 'right'),
);

// The single Admin navbar link, plus the pages it indexes.
const adminLink = navItems.find((item) => item.nav && item.admin);
const isAdmin = computed(() => user.value?.role === 'admin');
const adminActive = computed(
  () => (!!adminLink && isActive(adminLink.path)) || adminPages.some((page) => isActive(page.path)),
);

const accountName = computed(() => user.value?.displayName || user.value?.email || '');
const avatarUrl = computed(() => {
  if (!user.value) return '';
  const seed = user.value.displayName || user.value.email;
  return getAvatarUrl({ seed, ...user.value.avatarOptions }, 'svg');
});

async function handleLogout() {
  try {
    await auth.logout();
  } catch {
    // Ignore server-side logout failures; clear the session locally anyway.
  } finally {
    router.push('/');
  }
}

function isActive(path: string): boolean {
  return route.path === path || route.path.startsWith(path + '/');
}
</script>

<template>
  <div ref="navbar" class="navbar sticky top-0 z-40 gap-1 bg-base-100 shadow-sm border-b border-base-300/50">
    <!-- Left: branding + product logos, nav links -->
    <div ref="branding" class="flex-none flex items-center gap-2">
        <img
          v-if="brandingLogoUrl"
          :src="brandingLogoUrl"
          alt="Server logo"
          class="h-8 w-auto max-w-32 object-contain"
        />
        <router-link to="/" class="btn btn-ghost px-2">
          <img :src="brandLogo" alt="lanNexus2" class="h-8 w-auto" />
        </router-link>
    </div>
    <div ref="linkMeasurements" aria-hidden="true" class="absolute invisible pointer-events-none hidden md:flex w-max gap-1">
      <span v-for="item in publicLinks" :key="item.path" class="btn btn-ghost normal-case text-sm gap-2" :class="{ 'bg-base-300/60 font-medium': isActive(item.path) }">
        <component :is="item.icon" :size="16" />
        {{ item.label }}
      </span>
      <span class="btn btn-ghost normal-case text-sm gap-2">More <ChevronDown :size="14" /></span>
    </div>
    <div class="hidden md:flex flex-1 min-w-0 gap-1">
      <template v-for="(item, index) in publicLinks" :key="item.path">
        <a
          v-if="index < visibleLinkCount && item.newTab"
          :href="item.path"
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-ghost normal-case text-sm gap-2"
        >
          <component :is="item.icon" :size="16" />
          {{ item.label }}
        </a>
        <router-link
          v-else-if="index < visibleLinkCount"
          :to="item.path"
          class="btn btn-ghost normal-case text-sm gap-2"
          :class="{ 'bg-base-300/60 font-medium': isActive(item.path) }"
        >
          <component :is="item.icon" :size="16" />
          {{ item.label }}
        </router-link>
      </template>
      <details v-if="visibleLinkCount < publicLinks.length" ref="overflowMenu" class="dropdown dropdown-end" @keydown.esc.prevent="closeMenuWithFocus(overflowMenu)">
        <summary class="btn btn-ghost normal-case text-sm gap-2">More <ChevronDown :size="14" /></summary>
        <ul class="dropdown-content menu bg-base-100 rounded-box z-50 mt-2 w-52 p-2 shadow-lg border border-base-300/50" @click="overflowMenu?.removeAttribute('open')">
          <li v-for="item in publicLinks.slice(visibleLinkCount)" :key="item.path">
            <a v-if="item.newTab" :href="item.path" target="_blank" rel="noopener noreferrer" class="gap-3">
              <component :is="item.icon" :size="16" />
              {{ item.label }}
            </a>
            <router-link v-else :to="item.path" class="gap-3" :class="{ 'bg-base-300/60 font-medium': isActive(item.path) }">
              <component :is="item.icon" :size="16" />
              {{ item.label }}
            </router-link>
          </li>
        </ul>
      </details>
    </div>

    <!-- Right: admin link + auth controls -->
    <div ref="desktopControls" class="hidden md:flex flex-none w-max gap-1 items-center">
      <!-- Admin link -->
      <router-link
        v-if="isAdmin && adminLink"
        :to="adminLink.path"
        class="btn btn-ghost normal-case text-sm gap-2"
        :class="{ 'bg-base-300/60 font-medium': adminActive }"
      >
        <component :is="adminLink.icon" :size="16" />
        {{ adminLink.label }}
      </router-link>

      <!-- Account dropdown -->
      <div v-if="user" class="dropdown dropdown-end">
        <button tabindex="0" role="button" class="btn btn-ghost normal-case text-sm gap-2">
          <img :src="avatarUrl" alt="" class="w-6 h-6 rounded-full object-cover ring-1 ring-base-300" />
          <span class="truncate max-w-32">{{ accountName }}</span>
          <ChevronDown :size="14" class="opacity-60" />
        </button>
        <ul
          tabindex="0"
          class="dropdown-content menu bg-base-100 rounded-box z-50 mt-2 w-56 p-2 shadow-md border border-base-300/50"
        >
          <li>
            <router-link to="/accounts" class="gap-3">
              <CircleUser :size="16" />
              Account Settings
            </router-link>
          </li>
          <li>
            <button class="gap-3" @click="handleLogout">
              <LogOut :size="16" />
              Logout
            </button>
          </li>
        </ul>
      </div>
      <router-link v-else to="/login" class="btn btn-primary normal-case text-sm gap-2">
        <LogIn :size="16" />
        Login
      </router-link>

      <!-- Right-aligned links (Dashboard) -->
      <template v-for="item in rightLinks" :key="item.path">
        <a
          v-if="item.newTab"
          :href="item.path"
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-ghost normal-case text-sm gap-2"
          :class="{ 'btn-square gap-0': item.iconOnly }"
          :aria-label="item.iconOnly ? item.label : undefined"
        >
          <component :is="item.icon" :size="item.iconOnly ? 18 : 16" />
          <span v-if="!item.iconOnly">{{ item.label }}</span>
        </a>
        <router-link
          v-else
          :to="item.path"
          class="btn btn-ghost normal-case text-sm gap-2"
          :class="{ 'btn-square gap-0': item.iconOnly, 'bg-base-300/60 font-medium': isActive(item.path) }"
          :aria-label="item.iconOnly ? item.label : undefined"
        >
          <component :is="item.icon" :size="item.iconOnly ? 18 : 16" />
          <span v-if="!item.iconOnly">{{ item.label }}</span>
        </router-link>
      </template>
    </div>

    <!-- Mobile: hamburger with everything -->
    <details ref="mobileMenu" class="ml-auto flex-none md:hidden dropdown dropdown-end" @keydown.esc.prevent="closeMenuWithFocus(mobileMenu)">
      <summary class="btn btn-ghost btn-square" aria-label="Open navigation menu">
        <Menu :size="20" />
      </summary>
      <ul class="dropdown-content menu bg-base-100 rounded-box z-50 mt-2 w-52 p-2 shadow-lg border border-base-300/50" @click="mobileMenu?.removeAttribute('open')">
        <li v-for="item in mobileLinks" :key="item.path">
          <a
            v-if="item.newTab"
            :href="item.path"
            target="_blank"
            rel="noopener noreferrer"
            class="gap-3"
          >
            <component :is="item.icon" :size="16" />
            {{ item.label }}
          </a>
          <router-link v-else :to="item.path" class="gap-3">
            <component :is="item.icon" :size="16" />
            {{ item.label }}
          </router-link>
        </li>

        <template v-if="isAdmin && adminLink">
          <div class="divider my-1"></div>
          <li>
            <router-link :to="adminLink.path" class="gap-3">
              <component :is="adminLink.icon" :size="16" />
              {{ adminLink.label }}
            </router-link>
          </li>
        </template>

        <div class="divider my-1"></div>
        <template v-if="user">
          <li class="menu-title flex items-center gap-2">
            <img :src="avatarUrl" alt="" class="w-5 h-5 rounded-full object-cover ring-1 ring-base-300" />
            <span class="truncate">{{ accountName }}</span>
          </li>
          <li>
            <router-link to="/accounts" class="gap-3">
              <CircleUser :size="16" />
              Account Settings
            </router-link>
          </li>
          <li>
            <button class="gap-3" @click="handleLogout">
              <LogOut :size="16" />
              Logout
            </button>
          </li>
        </template>
        <li v-else>
          <router-link to="/login" class="gap-3 text-primary">
            <LogIn :size="16" />
            Login
          </router-link>
        </li>
      </ul>
    </details>
  </div>
</template>
