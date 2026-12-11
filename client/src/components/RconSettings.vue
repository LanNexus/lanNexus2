<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { deleteRconSettings, getRconSettings, updateRconSettings, type RconSettings } from '../api/servers';

const props = defineProps<{ serverId: number }>();
const emit = defineEmits<{ changed: [serverId: number] }>();
const settings = ref<RconSettings | null>(null);
const protocol = ref('');
const port = ref('');
const password = ref('');
const clearPassword = ref(false);
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const message = ref('');
const canSave = computed(() => protocol.value && /^\d+$/.test(port.value) && Number(port.value) >= 1 && Number(port.value) <= 65535);

function apply(value: RconSettings) {
  settings.value = value;
  protocol.value = value.protocol ?? value.protocols[0]?.id ?? '';
  port.value = value.port === null ? '' : String(value.port);
  password.value = '';
  clearPassword.value = false;
}

async function load() {
  loading.value = true;
  error.value = '';
  try { apply(await getRconSettings(props.serverId)); }
  catch { error.value = 'Failed to load RCON settings.'; }
  finally { loading.value = false; }
}

async function save() {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  error.value = '';
  message.value = '';
  try {
    apply(await updateRconSettings(props.serverId, {
      protocol: protocol.value, port: Number(port.value),
      ...(clearPassword.value ? { password: null } : password.value ? { password: password.value } : {}),
    }));
    message.value = 'RCON settings saved.';
    emit('changed', props.serverId);
  } catch (cause: any) { error.value = cause?.response?.data?.message || 'Failed to save RCON settings.'; }
  finally { saving.value = false; }
}

async function remove() {
  if (saving.value || !confirm('Remove RCON settings for this server?')) return;
  saving.value = true;
  error.value = '';
  message.value = '';
  try {
    await deleteRconSettings(props.serverId);
    apply({ protocol: null, port: null, hasPassword: false, protocols: settings.value?.protocols ?? [] });
    message.value = 'RCON settings removed.';
    emit('changed', props.serverId);
  } catch { error.value = 'Failed to remove RCON settings.'; }
  finally { saving.value = false; }
}

onMounted(load);
</script>

<template>
  <section class="mt-6 border-t border-base-300 pt-6" aria-labelledby="rcon-settings-title">
    <div class="flex flex-col gap-4">
      <h2 id="rcon-settings-title" class="text-lg font-semibold" tabindex="-1">RCON</h2>
      <p v-if="loading" role="status" class="text-sm opacity-70">Loading settings...</p>
      <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
      <template v-if="settings">
        <div class="grid gap-4 md:grid-cols-2">
          <label class="form-control gap-1" for="rcon-protocol">
            <span class="label-text">Protocol</span>
            <select id="rcon-protocol" v-model="protocol" class="select select-bordered w-full" :disabled="saving">
              <option v-for="item in settings.protocols" :key="item.id" :value="item.id">{{ item.label }}</option>
            </select>
          </label>
          <label class="form-control gap-1" for="rcon-port">
            <span class="label-text">RCON port</span>
            <input id="rcon-port" v-model="port" type="number" min="1" max="65535" class="input input-bordered w-full" :disabled="saving" @keydown.enter.prevent />
          </label>
          <label class="form-control gap-1" for="rcon-password">
            <span class="label-text">{{ settings.hasPassword ? 'Replace password' : 'Password' }}</span>
            <input id="rcon-password" v-model="password" type="password" maxlength="255" autocomplete="new-password" class="input input-bordered w-full" :disabled="saving || clearPassword" @keydown.enter.prevent />
          </label>
          <label v-if="settings.hasPassword" class="flex items-center gap-2 self-end pb-3">
            <input v-model="clearPassword" type="checkbox" class="checkbox checkbox-sm" :disabled="saving" />
            <span class="text-sm">Clear saved password</span>
          </label>
        </div>
        <p class="text-sm opacity-70">{{ settings.hasPassword ? 'A password is saved.' : 'No password saved.' }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" class="btn btn-sm btn-primary" :disabled="saving || !canSave" @click="save">Save RCON settings</button>
          <button v-if="settings.protocol" type="button" class="btn btn-sm btn-ghost text-error" :disabled="saving" @click="remove">Remove settings</button>
          <span v-if="message" role="status" class="text-sm">{{ message }}</span>
        </div>
      </template>
      <button v-else-if="error" type="button" class="btn btn-sm btn-outline self-start" @click="load">Retry</button>
    </div>
  </section>
</template>