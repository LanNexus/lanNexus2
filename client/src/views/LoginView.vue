<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import FormField from '../components/FormField.vue';

const auth = useAuthStore();
const router = useRouter();

const isRegister = ref(false);
const email = ref('');
const password = ref('');
const displayName = ref('');
const error = ref('');
const submitting = ref(false);

async function submit() {
  error.value = '';
  submitting.value = true;
  try {
    if (isRegister.value) {
      await auth.register(email.value, password.value, displayName.value || undefined);
    } else {
      await auth.login(email.value, password.value);
    }
    router.push('/');
  } catch (err: any) {
    error.value = err?.response?.data?.message || 'Something went wrong';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="flex justify-center mt-8">
    <div class="card w-96 bg-base-100 shadow-xl">
      <div class="card-body">
        <h2 class="card-title">{{ isRegister ? 'Register' : 'Login' }}</h2>

        <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>

        <form @submit.prevent="submit" class="flex flex-col gap-3">
          <FormField
            v-model="email"
            label="Email"
            id="email"
            name="email"
            type="email"
            autocomplete="email"
            required
          />

          <FormField
            v-model="password"
            label="Password"
            id="password"
            name="password"
            type="password"
            autocomplete="current-password"
            required
          />

          <FormField
            v-if="isRegister"
            v-model="displayName"
            label="Display Name"
            id="displayName"
            name="displayName"
            type="text"
            autocomplete="name"
          />

          <button type="submit" class="btn btn-primary mt-2" :disabled="submitting">
            <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
            {{ isRegister ? 'Register' : 'Login' }}
          </button>
        </form>

        <div class="text-center mt-2">
          <button class="link link-hover text-sm" @click="isRegister = !isRegister">
            {{ isRegister ? 'Already have an account? Login' : "Need an account? Register" }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
