<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import { navItems } from '../config/navigation';

const auth = useAuthStore();
const { user } = storeToRefs(auth);
const router = useRouter();

const navLinks = computed(() => navItems.filter((item) => item.nav));

function handleLogout() {
  auth.logout();
  router.push('/');
}
</script>

<template>
  <div class="navbar bg-base-100 shadow">
    <!-- Left: brand + nav items -->
    <div class="flex-1 gap-2">
      <router-link to="/" class="btn btn-ghost text-xl">lanNexus2</router-link>
      <router-link
        v-for="item in navLinks"
        :key="item.path"
        :to="item.path"
        class="btn btn-ghost hidden md:flex"
      >
        {{ item.label }}
      </router-link>
    </div>

    <!-- Right: auth controls -->
    <div class="flex-none gap-2 hidden md:flex">
      <template v-if="user">
        <span class="text-sm opacity-80">{{ user.email }}</span>
        <button class="btn btn-sm" @click="handleLogout">Logout</button>
      </template>
      <router-link v-else to="/login" class="btn btn-sm btn-primary">Login</router-link>
    </div>

    <!-- Mobile: hamburger with everything -->
    <div class="flex-none md:hidden dropdown dropdown-end">
      <button tabindex="0" role="button" class="btn btn-ghost">
        <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <ul tabindex="0" class="dropdown-content menu bg-base-100 rounded-box z-10 mt-2 w-40 p-2 shadow">
        <li v-for="item in navLinks" :key="item.path">
          <router-link :to="item.path" class="btn btn-ghost btn-sm w-full justify-start">
            {{ item.label }}
          </router-link>
        </li>
        <hr v-if="navLinks.length" class="my-1 opacity-20" />
        <template v-if="user">
          <li class="px-2 py-1 text-xs opacity-80">{{ user.email }}</li>
          <li><button class="btn btn-sm w-full" @click="handleLogout">Logout</button></li>
        </template>
        <li v-else><router-link to="/login" class="btn btn-sm btn-primary w-full">Login</router-link></li>
      </ul>
    </div>
  </div>
</template>
