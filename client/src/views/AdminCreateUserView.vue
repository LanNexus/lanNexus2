<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAdminStore } from '../stores/admin';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import AvatarPicker from '../components/AvatarPicker.vue';

const store = useAdminStore();
const router = useRouter();

const email = ref('');
const password = ref('');
const displayName = ref('');
const role = ref('user');
const avatarOptions = ref<Record<string, unknown> | null>(null);
const error = ref('');
const fieldErrors = ref<Record<string, string[]>>({});
const submitting = ref(false);

async function handleSubmit() {
  error.value = '';
  fieldErrors.value = {};
  submitting.value = true;
  try {
    await store.createUser({
      email: email.value,
      password: password.value,
      displayName: displayName.value || null,
      role: role.value,
      avatarOptions: avatarOptions.value,
    });
    router.push('/users');
  } catch (err: any) {
    error.value = err?.response?.data?.message || 'Failed to create user';
    fieldErrors.value = err?.response?.data?.details || {};
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <PageLayout>
    <template #title>Create User</template>

    <div class="flex flex-col gap-6 max-w-4xl mx-auto">
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">User Details</h2>

          <div v-if="error" class="alert alert-error text-sm py-2">{{ error }}</div>

          <form @submit.prevent="handleSubmit" class="flex flex-col gap-3 mt-2">
            <FormField
              v-model="email"
              label="Email"
              id="email"
              name="email"
              type="email"
              autocomplete="off"
              required
              :error="fieldErrors.email?.[0]"
            />

            <FormField
              v-model="password"
              label="Password"
              id="password"
              name="password"
              type="password"
              autocomplete="new-password"
              required
              :error="fieldErrors.password?.[0]"
            />

            <FormField
              v-model="displayName"
              label="Display Name"
              id="displayName"
              name="displayName"
              type="text"
              autocomplete="off"
              :error="fieldErrors.displayName?.[0]"
            />

            <FormField
              v-model="role"
              label="Role"
              id="role"
              name="role"
              variant="select"
              :options="[
                { value: 'user', label: 'User' },
                { value: 'moderator', label: 'Moderator' },
                { value: 'admin', label: 'Admin' },
              ]"
              :error="fieldErrors.role?.[0]"
            />

            <div class="card-actions justify-end mt-2">
              <button type="submit" class="btn btn-primary" :disabled="submitting">
                <span v-if="submitting" class="loading loading-spinner loading-sm"></span>
                Create User
              </button>
            </div>
          </form>
        </div>
      </div>

      <AvatarPicker :save-handler="undefined" :hide-actions="true" @update:options="avatarOptions = $event" />
    </div>
  </PageLayout>
</template>
