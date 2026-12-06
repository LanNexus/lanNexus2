<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { acknowledgeGameUpgrade, gameUpgradeState, refreshGameUpgrade, submitGameUpgrade, upgradeTarget } from '../services/game-repository-upgrade';
import type { GameRepositoryUpgradeTarget } from '../api/games';

const props = defineProps<{ gameId: string; gameName: string }>();
const emit = defineEmits<{ changed: [] }>();
const state = computed(() => gameUpgradeState(props.gameId));
const review = ref<GameRepositoryUpgradeTarget | null>(null);
const labels: Record<string, string> = {
  not_tracked: 'This game is not tracked at a repository revision.',
  unavailable: 'Repository status is unavailable or invalid.',
  missing: 'The repository item no longer exists.',
  unsupported: 'This repository does not support revision history.',
  recreated: 'The repository item was recreated and cannot be upgraded automatically.',
  up_to_date: 'This game is up to date.',
  update_available: 'A repository update is available.',
};

watch(() => props.gameId, (id) => {
  review.value = null;
  const current = gameUpgradeState(id);
  if (!current.busy && !current.uncertain) void refreshGameUpgrade(id);
}, { immediate: true });

watch(() => state.value.completed, () => { emit('changed'); });
onUnmounted(() => { review.value = null; });

function openReview() {
  if (state.value.busy || state.value.loading || state.value.uncertain) return;
  review.value = upgradeTarget(state.value.status);
}

async function confirm() {
  const target = review.value;
  if (!target) return;
  review.value = null;
  await submitGameUpgrade(props.gameId, target);
}

</script>

<template>
  <section class="border-t border-base-300 pt-4 mt-4" aria-label="Game repository upgrade">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-semibold">Repository upgrade</h3>
      <div class="flex gap-2">
        <button class="btn btn-ghost btn-sm" :disabled="state.loading || state.busy" @click="refreshGameUpgrade(gameId)">Refresh status</button>
        <button class="btn btn-outline btn-sm" :disabled="state.loading || state.busy || state.uncertain || !upgradeTarget(state.status)" @click="openReview">Review upgrade</button>
      </div>
    </div>
    <p v-if="state.loading" role="status" class="text-sm mt-2">Checking repository status...</p>
    <p v-else-if="state.status" class="text-sm mt-2">{{ labels[state.status.status] || 'Unknown repository status.' }}</p>
    <p v-if="state.status?.status === 'update_available' && !upgradeTarget(state.status)" role="alert" class="text-sm mt-2">The revision information is invalid; this update cannot be attempted.</p>
    <p v-if="state.status?.current?.revision" class="text-sm opacity-70">Installed revision: {{ state.status.current.revision }}<template v-if="state.status.latest?.revision">; latest revision: {{ state.status.latest.revision }}</template></p>
    <p v-if="state.busy" role="status" class="text-sm mt-2"><span class="loading loading-spinner loading-xs"></span> Upgrade in progress. This may take a long time; progress is not available.</p>
    <p v-if="state.message" role="status" class="text-sm mt-2">{{ state.message }}</p>
    <div v-if="state.uncertain" class="mt-2 text-sm">
      <p>Refresh status and independently verify the outcome before another attempt. A status check alone cannot prove that the earlier request has finished.</p>
      <button class="btn btn-warning btn-sm mt-2" :disabled="!state.checkedAfterFailure || state.loading || state.busy" @click="acknowledgeGameUpgrade(gameId)">I verified the outcome</button>
    </div>
  </section>

  <Teleport to="body">
    <div v-if="review" class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="game-upgrade-title">
      <div class="modal-box">
        <h3 id="game-upgrade-title" class="font-bold text-lg">Review game upgrade</h3>
        <p class="mt-3">Upgrade <strong>{{ gameName }}</strong> from revision {{ state.status?.current?.revision }} to revision {{ review.revision }}?</p>
        <p class="mt-3">Game metadata, scripts, artwork and archive will be replaced. Existing file associations remain and the revision's attachments are added. The local game ID and publication status are preserved.</p>
        <p class="mt-3">Linked active or installed servers are not redeployed or restarted. Some inherited server settings may change.</p>
        <p class="mt-3">Unsaved edits in other forms are not included in this review and may overwrite the upgrade if saved later.</p>
        <p class="mt-3 text-xs font-mono break-all">Generation: {{ review.generation }}<br />SHA-256: {{ review.digest }}</p>
        <div class="modal-action">
          <button class="btn btn-ghost" @click="review = null">Cancel</button>
          <button class="btn btn-warning" @click="confirm">Confirm upgrade</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>