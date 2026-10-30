<script setup lang="ts">
</script>

<template>
  <div class="hero min-h-[60vh] bg-base-200">
    <div class="hero-content text-center">
      <div class="max-w-md">
        <h1 class="text-5xl font-bold">lanNexus2</h1>
        <p class="py-6 opacity-70">Game server management platform</p>
        <div class="flex justify-center gap-2">
          <router-link to="/games" class="btn btn-primary">Browse Games</router-link>
          <router-link to="/login" class="btn btn-outline">Login</router-link>
        </div>
      </div>
    </div>
  </div>
</template>
