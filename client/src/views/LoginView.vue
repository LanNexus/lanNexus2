<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { computed } from 'vue';
import { Icon } from '@iconify/vue';
import FormField from '../components/FormField.vue';
import PageLayout from '../components/PageLayout.vue';
import AvatarPicker from '../components/AvatarPicker.vue';
import { getDiscordLoginUrl } from '../api/auth';

const auth = useAuthStore();
const router = useRouter();

const isRegister = ref(false);
const email = ref('');
const password = ref('');
const displayName = ref('');
const avatarOptions = ref<Record<string, unknown> | undefined>(undefined);
const error = ref('');
const submitting = ref(false);
const discordLoginUrl = computed(() => getDiscordLoginUrl());

onMounted(async () => {
  try {
    await auth.loadConfig();
  } catch {
    error.value = 'Failed to load sign-in options. Please refresh to try again.';
  }
});

async function submit() {
  error.value = '';
  submitting.value = true;
  try {
    if (isRegister.value) {
      await auth.register(
        email.value,
        password.value,
        displayName.value || undefined,
        avatarOptions.value,
      );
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
  <PageLayout>
    <template #title>{{ isRegister ? 'Register' : 'Login' }}</template>

    <!-- Login: centered narrow card -->
    <div v-if="!isRegister" class="flex justify-center">
      <div class="card bg-base-100 shadow-md w-96">
        <div class="card-body">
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

            <button type="submit" class="btn btn-primary mt-2" :disabled="submitting">
              <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
              Login
            </button>
          </form>

          <template v-if="auth.discordEnabled">
            <div class="divider my-2">OR</div>

            <a :href="discordLoginUrl" class="btn btn-outline w-full">
              <Icon icon="mdi:discord" class="w-5 h-5" />
              Login with Discord
            </a>
          </template>

          <div class="text-center mt-2">
            <button class="link link-hover text-sm" @click="isRegister = true">
              Need an account? Register
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Register: same layout as create/edit user pages -->
    <div v-else class="flex flex-col gap-6 max-w-4xl mx-auto">
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Account Details</h2>

          <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>

          <form @submit.prevent="submit" class="flex flex-col gap-3 mt-2">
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
              autocomplete="new-password"
              required
            />

            <FormField
              v-model="displayName"
              label="Display Name"
              id="displayName"
              name="displayName"
              type="text"
              autocomplete="name"
            />

            <div class="card-actions justify-end mt-2">
              <button type="submit" class="btn btn-primary" :disabled="submitting">
                <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
                Register
              </button>
            </div>
          </form>

          <div class="text-center mt-2">
            <button class="link link-hover text-sm" @click="isRegister = false">
              Already have an account? Login
            </button>
          </div>
        </div>
      </div>

      <AvatarPicker :self="false" hide-actions @update:options="avatarOptions = $event" />
    </div>
  </PageLayout>
</template>
