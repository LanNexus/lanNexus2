<script setup lang="ts">
import { computed } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import { ChevronDown, CircleUser, LogIn, LogOut, Menu } from 'lucide-vue-next';
import { getAvatarUrl } from '../api/avatars';
import { navItems } from '../config/navigation';
import brandLogo from '../assets/logo.svg';

const auth = useAuthStore();
const { user } = storeToRefs(auth);
const router = useRouter();
const route = useRoute();

// Desktop left links exclude the right-aligned items.
const publicLinks = computed(
  () => navItems.filter((item) => item.nav && !item.admin && item.align !== 'right' && !item.children?.length),
);
// Mobile keeps the natural nav order, including right-aligned items.
const mobileLinks = computed(() => navItems.filter((item) => item.nav && !item.admin && !item.children?.length));
// Right-aligned desktop links (Dashboard).
const rightLinks = computed(
  () => navItems.filter((item) => item.nav && !item.admin && item.align === 'right' && !item.children?.length),
);

// Admin pages live under one dropdown group; its children carry the real routes.
const adminMenu = navItems.find((item) => item.nav && item.admin && !!item.children?.length);
const isAdmin = computed(() => user.value?.role === 'admin');
const adminChildren = computed(() => (isAdmin.value ? adminMenu?.children ?? [] : []));
const adminActive = computed(() => adminChildren.value.some((child) => isActive(child.path)));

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
  <div class="navbar bg-base-100 shadow-sm border-b border-base-300/50">
    <!-- Left: brand + nav links -->
    <div class="flex-1 gap-1">
      <router-link to="/" class="btn btn-ghost px-2">
        <img :src="brandLogo" alt="lanNexus2" class="h-8 w-auto" />
      </router-link>
      <template v-for="item in publicLinks" :key="item.path">
        <a
          v-if="item.newTab"
          :href="item.path"
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-ghost hidden md:flex normal-case text-sm gap-2"
        >
          <component :is="item.icon" :size="16" />
          {{ item.label }}
        </a>
        <router-link
          v-else
          :to="item.path"
          class="btn btn-ghost hidden md:flex normal-case text-sm gap-2"
          :class="{ 'bg-base-300/60 font-medium': isActive(item.path) }"
        >
          <component :is="item.icon" :size="16" />
          {{ item.label }}
        </router-link>
      </template>

    </div>

    <!-- Right: admin dropdown + auth controls -->
    <div class="flex-none gap-1 hidden md:flex items-center">
      <!-- Admin dropdown -->
      <div v-if="isAdmin && adminMenu" class="dropdown dropdown-end">
        <button
          tabindex="0"
          role="button"
          class="btn btn-ghost normal-case text-sm gap-2"
          :class="{ 'bg-base-300/60 font-medium': adminActive }"
        >
          <component :is="adminMenu.icon" :size="16" />
          {{ adminMenu.label }}
          <ChevronDown :size="14" class="opacity-60" />
        </button>
        <ul
          tabindex="0"
          class="dropdown-content menu bg-base-100 rounded-box z-50 mt-2 w-56 p-2 shadow-md border border-base-300/50"
        >
          <li v-for="item in adminChildren" :key="item.path">
            <router-link :to="item.path" class="gap-3">
              <component :is="item.icon" :size="16" />
              {{ item.label }}
            </router-link>
          </li>
        </ul>
      </div>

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
    <div class="flex-none md:hidden dropdown dropdown-end">
      <button tabindex="0" role="button" class="btn btn-ghost btn-square">
        <Menu :size="20" />
      </button>
      <ul tabindex="0" class="dropdown-content menu bg-base-100 rounded-box z-10 mt-2 w-52 p-2 shadow-lg border border-base-300/50">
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

        <template v-if="adminChildren.length">
          <div class="divider my-1"></div>
          <li class="menu-title">{{ adminMenu?.label }}</li>
          <li v-for="item in adminChildren" :key="item.path">
            <router-link :to="item.path" class="gap-3">
              <component :is="item.icon" :size="16" />
              {{ item.label }}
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
    </div>
  </div>
</template>
