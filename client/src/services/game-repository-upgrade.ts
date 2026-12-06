import { reactive } from 'vue';
import { getGameRepositoryUpgrade, upgradeGameRepository } from '../api/games';
import type { GameRepositoryUpgradeStatus, GameRepositoryUpgradeTarget } from '../api/games';

export interface UpgradeState {
  status: GameRepositoryUpgradeStatus | null;
  loading: boolean;
  busy: boolean;
  uncertain: boolean;
  checkedAfterFailure: boolean;
  message: string;
  completed: number;
}

const states = new Map<string, UpgradeState>();

function rememberUncertain(id: string, value: boolean): void {
  try {
    if (value) sessionStorage.setItem(`game-upgrade:${id}`, 'uncertain');
    else sessionStorage.removeItem(`game-upgrade:${id}`);
  } catch {}
}

function wasUncertain(id: string): boolean {
  try { return sessionStorage.getItem(`game-upgrade:${id}`) === 'uncertain'; }
  catch { return false; }
}

export function gameUpgradeState(id: string): UpgradeState {
  let state = states.get(id);
  if (!state) {
    const uncertain = wasUncertain(id);
    state = reactive({ status: null, loading: false, busy: false, uncertain, checkedAfterFailure: false,
      message: uncertain ? 'A previous upgrade may have completed. Verify the outcome before another attempt.' : '', completed: 0 });
    states.set(id, state);
  }
  return state;
}

export function acknowledgeGameUpgrade(id: string): void {
  const state = gameUpgradeState(id);
  if (!state.uncertain || !state.checkedAfterFailure || state.busy || state.loading) return;
  state.uncertain = false;
  state.message = 'Outcome acknowledged. Review the current status before proceeding.';
  rememberUncertain(id, false);
}

export function upgradeTarget(status: GameRepositoryUpgradeStatus | null): GameRepositoryUpgradeTarget | null {
  if (!status || status.status !== 'update_available' || !status.latest || !status.current) return null;
  const { current, latest, localToken } = status;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const digest = /^[a-f0-9]{64}$/;
  if (!current.generation || !uuid.test(current.generation) || latest.generation !== current.generation ||
      !Number.isSafeInteger(current.revision) || !current.revision || current.revision < 1 ||
      !Number.isSafeInteger(latest.revision) || !latest.revision || latest.revision <= current.revision ||
      latest.revision >= Number.MAX_SAFE_INTEGER || !current.digest || !digest.test(current.digest) ||
      !latest.digest || !digest.test(latest.digest) || !localToken || !digest.test(localToken)) return null;
  return { generation: latest.generation, revision: latest.revision, digest: latest.digest, localToken };
}

export async function refreshGameUpgrade(id: string): Promise<void> {
  const state = gameUpgradeState(id);
  if (state.loading || state.busy) return;
  state.loading = true;
  state.status = null;
  state.checkedAfterFailure = false;
  try {
    state.status = await getGameRepositoryUpgrade(id);
    if (state.uncertain) state.checkedAfterFailure = true;
  } catch {
    state.message = 'Could not check the repository upgrade status.';
  } finally {
    state.loading = false;
  }
}

export async function submitGameUpgrade(id: string, target: GameRepositoryUpgradeTarget): Promise<void> {
  const state = gameUpgradeState(id);
  const eligible = upgradeTarget(state.status);
  if (state.busy || state.loading || state.uncertain || !eligible ||
      Object.keys(eligible).some(key => eligible[key as keyof GameRepositoryUpgradeTarget] !== target[key as keyof GameRepositoryUpgradeTarget])) return;
  state.busy = true;
  state.message = '';
  rememberUncertain(id, true);
  try {
    await upgradeGameRepository(id, target);
    rememberUncertain(id, false);
    state.status = null;
    state.completed++;
    state.message = 'Game upgrade completed.';
  } catch (failure: any) {
    state.status = null;
    if (failure?.response?.status === 409) {
      rememberUncertain(id, false);
      state.message = 'The game or repository changed. Status was refreshed; review the new revision before confirming.';
    } else {
      state.uncertain = true;
      state.checkedAfterFailure = false;
      state.message = 'The upgrade could not be confirmed and may still have completed. Check the game and repository before considering another attempt.';
    }
  } finally {
    state.busy = false;
  }
  if (!state.uncertain) await refreshGameUpgrade(id);
}