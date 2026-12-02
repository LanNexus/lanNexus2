<script setup lang="ts">
useHead({ title: 'Cloud account' });
useResponseHeader('Referrer-Policy').value = 'no-referrer';

const { data: account, refresh } = await useFetch('/api/identity/account');
const route = useRoute();
const discordCollision = computed(() => route.query.discord_error === 'account_exists');
const registering = ref(route.query.register === '1' && !discordCollision.value);
const lanSignIn = computed(() => typeof route.query.lan_sign_in === 'string' ? route.query.lan_sign_in : null);
const lanShare = computed(() => typeof route.query.lan_share === 'string' ? route.query.lan_share : null);
const discordReturned = route.query.discord === '1';
function discordStartUrl(options: Record<string, string> = {}) {
  const params = new URLSearchParams(options);
  if (lanSignIn.value) params.set('lan_sign_in', lanSignIn.value);
  return params.size ? `/api/identity/discord/start?${params}` : '/api/identity/discord/start';
}
const checkingSession = ref(!discordCollision.value && Boolean(lanSignIn.value || lanShare.value || discordReturned));
const handoffFailed = ref(false);
const username = ref(account.value?.user?.username ?? '');
const displayName = ref(account.value?.user?.displayName ?? '');
const email = ref('');
const themeMode = ref<'system' | 'light' | 'dark'>('system');
const avatarSeed = ref('');
const password = ref('');
const currentPassword = ref('');
const newPassword = ref('');
const linkPassword = ref('');
const replicaId = ref('');
const code = ref('');
const discordErrors: Record<string, string> = {
  unavailable: 'Discord sign-in is unavailable.',
  sign_in_first: 'Sign in to your Cloud account before linking Discord.',
  expired: 'This Discord request expired. Please try again.',
  cancelled: 'Discord authorization was cancelled.',
  failed: 'Could not verify your Discord account. Please try again.',
  already_linked: 'This Discord account or Cloud account already has a different link.',
  email_required: 'Verify your email in Discord before using it to create a Cloud account.',
  account_limit: 'Cloud has reached its account limit. Contact your Cloud administrator.',
};
const error = ref(typeof route.query.discord_error === 'string' && Object.hasOwn(discordErrors, route.query.discord_error)
  ? discordErrors[route.query.discord_error] : '');
const message = ref('');
const busy = ref(false);

watch(() => account.value?.user, (user) => {
  username.value = user?.username ?? '';
  displayName.value = user?.displayName ?? '';
  email.value = user?.email ?? '';
  themeMode.value = user?.themeMode ?? 'system';
  avatarSeed.value = typeof user?.avatarOptions?.seed === 'string' ? user.avatarOptions.seed : '';
  if (!user?.replicas.some(replica => replica.id === replicaId.value)) {
    replicaId.value = user?.replicas[0]?.id ?? '';
  }
}, { immediate: true });

onMounted(async () => {
  // A Strict Cloud session cookie may be absent during the first navigation.
  // Completing the request from the Cloud page uses the browser's Cloud session.
  const requestId = lanSignIn.value;
  try {
    if (discordReturned) await refresh();
    if (lanShare.value) {
      const code = typeof route.query.lan_proof === 'string' ? route.query.lan_proof : undefined;
      const { redirect } = await $fetch('/api/identity/share', { method: 'POST', body: {
        action: code ? 'finish' : 'begin', requestId: lanShare.value, ...(code ? { code } : {}),
      } });
      window.location.replace(redirect);
    } else if (requestId && !error.value && !discordCollision.value) {
      await finishLanSignIn(requestId);
    }
  } catch (cause) {
    const failure = cause as { data?: { statusMessage?: string }; status?: number };
    if (failure.status === 401) {
      if (account.value) account.value = { ...account.value, user: null };
    } else {
      handoffFailed.value = true;
      error.value = failure.data?.statusMessage ?? 'Could not sign in to this LAN';
    }
  } finally {
    checkingSession.value = false;
  }
});

async function finishLanSignIn(requestId: string) {
  const { redirect } = await $fetch('/api/identity/continue', {
    method: 'POST', body: { requestId, silent: route.query.lan_prompt === 'none' },
  });
  window.location.replace(redirect);
}

async function submit(action: string, body: object, success = '') {
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const result = await $fetch<{ code?: string }>(`/api/identity/${action}`, { method: 'POST', body });
    if (result.code) {
      code.value = result.code;
    } else {
      code.value = '';
      await refresh();
      if (lanSignIn.value && action === 'login' && !discordCollision.value) await finishLanSignIn(lanSignIn.value);
    }
    password.value = '';
    currentPassword.value = '';
    newPassword.value = '';
    linkPassword.value = '';
    message.value = success;
  } catch (cause) {
    const failure = cause as { data?: { statusMessage?: string }; status?: number };
    if (failure.status === 401 && account.value?.user) {
      // A password change on a paired LAN may have ended this session.
      await refresh();
    }
    error.value = failure.data?.statusMessage ?? 'Could not save the Cloud account';
  } finally {
    busy.value = false;
  }
}

async function useExistingAccount() {
  if (!lanSignIn.value) return;
  busy.value = true;
  error.value = '';
  try {
    await finishLanSignIn(lanSignIn.value);
  } catch (cause) {
    const failure = cause as { data?: { statusMessage?: string } };
    error.value = failure.data?.statusMessage ?? 'Could not sign in to this LAN';
  } finally {
    busy.value = false;
  }
}

function saveProfile() {
  const profile = account.value?.user;
  if (!profile) return;
  const previousSeed = typeof profile.avatarOptions?.seed === 'string' ? profile.avatarOptions.seed : '';
  const avatar = { ...profile.avatarOptions };
  if (avatarSeed.value.trim()) avatar.seed = avatarSeed.value.trim();
  else delete avatar.seed;
  const changes = {
    ...(username.value !== profile.username ? { username: username.value } : {}),
    ...(displayName.value !== profile.displayName ? { displayName: displayName.value } : {}),
    ...(email.value !== profile.email ? { email: email.value } : {}),
    ...(themeMode.value !== profile.themeMode ? { themeMode: themeMode.value } : {}),
    ...(avatarSeed.value.trim() !== previousSeed ? { avatar: Object.keys(avatar).length ? JSON.stringify(avatar) : '' } : {}),
  };
  if (Object.keys(changes).length) void submit('profile', changes, 'Profile saved');
}
</script>

<template>
  <div class="mx-auto max-w-lg space-y-6 px-4 py-8">
    <div class="flex items-center justify-between gap-2">
      <h1 class="text-2xl font-bold">Cloud account</h1>
      <button v-if="account?.user" class="btn btn-ghost" :disabled="busy" @click="submit('logout', {})">Sign out</button>
    </div>
    <div class="flex flex-wrap gap-4 text-sm">
      <NuxtLink class="link" to="/events">Events</NuxtLink>
      <NuxtLink v-if="account?.user" class="link" to="/orders">My ticket orders</NuxtLink>
    </div>
    <p v-if="error" role="alert" class="alert alert-error">{{ error }}</p>
    <p v-if="message" role="status" class="alert alert-success">{{ message }}</p>
    <p v-if="!account?.enabled">Cloud accounts are unavailable.</p>
    <p v-else-if="checkingSession || (lanSignIn && account.user && !error && !discordCollision)" role="status">Returning to LAN Nexus…</p>
    <div v-else-if="discordCollision && account.user" class="card border border-base-300">
      <div class="card-body gap-4">
        <h2 class="card-title">Use your existing Cloud account</h2>
        <p>Signed in as <strong>{{ account.user.username }}</strong>. Linking Discord keeps your existing LAN access.</p>
        <a v-if="account.discordEnabled && !account.user.discordLinked" :href="discordStartUrl({ link: '1' })" class="btn btn-primary">
          Link Discord
        </a>
        <button v-if="lanSignIn" class="btn btn-outline" :disabled="busy" @click="useExistingAccount">
          Continue to LAN without linking Discord
        </button>
        <a href="/account" class="link">Back to your Cloud account</a>
      </div>
    </div>
    <a v-else-if="handoffFailed || (lanSignIn && account.user)" href="/account" class="link">Back to your Cloud account</a>
    <div v-else-if="!account.user" class="card border border-base-300">
      <form class="card-body gap-4" @submit.prevent="submit(registering ? 'register' : 'login', registering
        ? { username, displayName, email, password } : { username, password })">
        <h2 class="card-title">{{ discordCollision ? 'Sign in to your existing Cloud account' : registering ? 'Create account' : 'Sign in' }}</h2>
        <p v-if="discordCollision">
          A Cloud account already uses your Discord username or email. Sign in to that account to link Discord and keep your LAN access.
        </p>
        <label class="flex flex-col gap-1">
          Username
          <input v-model="username" class="input w-full" autocomplete="username" minlength="3" maxlength="32" required>
        </label>
        <label v-if="registering" class="flex flex-col gap-1">
          Display name
          <input v-model="displayName" class="input w-full" autocomplete="name" maxlength="100" required>
        </label>
        <label v-if="registering" class="flex flex-col gap-1">
          Email
          <input v-model="email" class="input w-full" type="email" autocomplete="email" maxlength="255" required>
        </label>
        <label class="flex flex-col gap-1">
          Password
          <input v-model="password" class="input w-full" type="password" :autocomplete="registering ? 'new-password' : 'current-password'"
            :minlength="registering ? 8 : undefined" maxlength="128" required>
        </label>
        <button class="btn btn-primary" :disabled="busy">{{ registering ? 'Create account' : 'Sign in' }}</button>
        <a v-if="account.discordEnabled" :href="discordStartUrl(discordCollision ? { separate: '1' } : {})" class="btn btn-outline">
          {{ discordCollision ? 'Create a separate account with Discord' : 'Continue with Discord' }}
        </a>
        <button v-if="!discordCollision" class="link" type="button" :disabled="busy" @click="registering = !registering; password = ''; error = ''">
          {{ registering ? 'Already have a Cloud account? Sign in' : 'Create a Cloud account' }}
        </button>
      </form>
    </div>
    <template v-else>
      <div class="card border border-base-300">
        <form class="card-body gap-4" @submit.prevent="saveProfile">
          <h2 class="card-title">Shared profile</h2>
          <label class="flex flex-col gap-1">
            Username
            <input v-model="username" class="input w-full" autocomplete="username" minlength="3" maxlength="32" required>
          </label>
          <label class="flex flex-col gap-1">
            Display name
            <input v-model="displayName" class="input w-full" autocomplete="name" maxlength="100" required>
          </label>
          <label class="flex flex-col gap-1">
            Email
            <input v-model="email" type="email" class="input w-full" autocomplete="email" maxlength="255">
          </label>
          <label class="flex flex-col gap-1">
            Theme
            <select v-model="themeMode" class="select w-full">
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label class="flex flex-col gap-1">
            Avatar name
            <input v-model="avatarSeed" class="input w-full" maxlength="100" autocomplete="off">
          </label>
          <button class="btn btn-primary" :disabled="busy">Save profile</button>
        </form>
      </div>
      <div class="card border border-base-300">
        <form class="card-body gap-4" @submit.prevent="account.user.hasPassword
          ? submit('password', { currentPassword, newPassword }, 'Password updated')
          : submit('set-password', { newPassword }, 'Password set')">
          <h2 class="card-title">{{ account.user.hasPassword ? 'Change password' : 'Set a Cloud password' }}</h2>
          <p v-if="!account.user.hasPassword">Set a password to sign in when your LAN is offline.</p>
          <label v-if="account.user.hasPassword" class="flex flex-col gap-1">
            Current password
            <input v-model="currentPassword" class="input w-full" type="password" autocomplete="current-password" maxlength="128" required>
          </label>
          <label class="flex flex-col gap-1">
            New password
            <input v-model="newPassword" class="input w-full" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
          </label>
          <button class="btn btn-primary" :disabled="busy">{{ account.user.hasPassword ? 'Change password' : 'Set password' }}</button>
        </form>
      </div>
      <div v-if="account.discordEnabled || account.user.discordLinked" class="card border border-base-300">
        <div class="card-body gap-4">
          <h2 class="card-title">Discord</h2>
          <template v-if="account.user.discordLinked">
            <p>Discord is linked to this Cloud account.</p>
            <button v-if="account.user.hasPassword" class="btn btn-outline" :disabled="busy" @click="submit('discord-unlink', {}, 'Discord disconnected')">
              Disconnect Discord
            </button>
          </template>
          <template v-else>
            <p>Link Discord for online sign-in. Keep your Cloud password for offline LAN sign-in.</p>
            <a href="/api/identity/discord/start?link=1" class="btn btn-outline">Link Discord</a>
          </template>
        </div>
      </div>
      <div v-if="account.user.hasPassword && account.user.replicas.length" class="card border border-base-300">
        <form class="card-body gap-4" @submit.prevent="submit('link-code', { replicaId, currentPassword: linkPassword })">
          <h2 class="card-title">Link an existing LAN account</h2>
          <p class="text-sm">Copy the code to Account Settings on your LAN. The code works once and expires in five minutes.</p>
          <label class="flex flex-col gap-1">
            LAN instance
            <select v-model="replicaId" class="select w-full">
              <option v-for="replica in account.user.replicas" :key="replica.id" :value="replica.id">{{ replica.name }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1">
            Current password
            <input v-model="linkPassword" class="input w-full" type="password" autocomplete="current-password" maxlength="128" required>
          </label>
          <button class="btn btn-outline" :disabled="busy">Generate link code</button>
          <input v-if="code" :value="code" class="input w-full font-mono" readonly aria-label="Link code" @focus="($event.target as HTMLInputElement).select()">
        </form>
      </div>
    </template>
  </div>
</template>
