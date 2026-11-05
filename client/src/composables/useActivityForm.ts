import { ref, computed, watch } from 'vue';
import { useGamesStore } from '../stores/games';
import type { Activity } from '../api/activities';

export function useActivityForm(activity?: Activity | null) {
  const gamesStore = useGamesStore();

  const form = ref({
    title: '',
    description: '',
    startTime: '',
    duration: '',
    gameId: '',
  });

  // Track whether the title was auto-set from a game selection
  const autoTitleGameId = ref<string | null>(null);

  // Initialize from existing activity (edit mode)
  if (activity) {
    const durationMs = new Date(activity.endTime).getTime() - new Date(activity.startTime).getTime();
    form.value = {
      title: activity.title,
      description: activity.description || '',
      startTime: toLocalDatetime(new Date(activity.startTime)),
      duration: formatDurationInput(durationMs),
      gameId: activity.gameId || '',
    };
    // If the title matches "Playing X" for the linked game, mark as auto-set
    if (activity.gameId && activity.title === `Playing ${gameName(activity.gameId)}`) {
      autoTitleGameId.value = activity.gameId;
    }
  } else {
    // Default start time to now for new activities
    form.value.startTime = toLocalDatetime(new Date());
  }

  const gameOptions = computed(() => {
    const options = [{ value: '', label: 'No game linked' }];
    for (const game of gamesStore.games) {
      options.push({ value: game.id, label: game.name });
    }
    return options;
  });

  const selectedGame = computed(() => {
    if (!form.value.gameId) return null;
    return gamesStore.games.find((g) => g.id === form.value.gameId) || null;
  });

  const computedEndTime = computed(() => {
    if (!form.value.startTime || !form.value.duration) return null;
    const durationMs = parseDuration(form.value.duration);
    if (!durationMs) return null;
    return new Date(new Date(form.value.startTime).getTime() + durationMs);
  });

  // Auto-fill/update title when game changes and title is in auto-set format
  watch(
    () => form.value.gameId,
    (newGameId, oldGameId) => {
      if (!newGameId) {
        // Cleared the game — only reset title if it was auto-set from a game
        if (autoTitleGameId.value && form.value.title === `Playing ${gameName(autoTitleGameId.value)}`) {
          form.value.title = '';
        }
        autoTitleGameId.value = null;
        return;
      }

      const game = gamesStore.games.find((g) => g.id === newGameId);
      if (!game) return;

      // If title is empty or was auto-set from a previous game, update it
      const titleForOldGame = oldGameId ? `Playing ${gameName(oldGameId)}` : '';
      if (!form.value.title || form.value.title === titleForOldGame) {
        form.value.title = `Playing ${game.name}`;
        autoTitleGameId.value = newGameId;
      }
    },
  );

  // When user manually types a title, stop auto-updating
  watch(
    () => form.value.title,
    (newTitle) => {
      if (autoTitleGameId.value && newTitle !== `Playing ${gameName(autoTitleGameId.value)}`) {
        autoTitleGameId.value = null;
      }
    },
  );

  function toLocalDatetime(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${
      pad(date.getMonth() + 1)
    }-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function gameName(gameId: string): string {
    return gamesStore.games.find((g) => g.id === gameId)?.name || '';
  }

  /** Parse duration string like "1h", "30m", "60s", "1h30m" into ms */
  function parseDuration(input: string): number | null {
    if (!input.trim()) return null;
    let totalMs = 0;
    const parts = input.toLowerCase().match(/(\d+)\s*(h|m|s)/g);
    if (!parts) return null;
    for (const part of parts) {
      const match = part.match(/(\d+)\s*(h|m|s)/);
      if (!match) continue;
      const value = parseInt(match[1]!, 10);
      const unit = match[2];
      if (unit === 'h') totalMs += value * 3_600_000;
      else if (unit === 'm') totalMs += value * 60_000;
      else if (unit === 's') totalMs += value * 1000;
    }
    return totalMs > 0 ? totalMs : null;
  }

  /** Format ms to short duration like "1h 30m" */
  function formatDurationInput(ms: number): string {
    const totalSeconds = Math.round(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts: string[] = [];
    if (hours) parts.push(`${hours}h`);
    if (minutes) parts.push(`${minutes}m`);
    if (seconds) parts.push(`${seconds}s`);
    return parts.join(' ');
  }

  function validate(): { error?: string; payload?: Record<string, unknown> } {
    if (!form.value.startTime) {
      return { error: 'Start time is required' };
    }
    const durationMs = parseDuration(form.value.duration);
    if (!durationMs || durationMs <= 0) {
      return { error: 'Duration is required (e.g. 1h, 30m, 60s)' };
    }
    const start = new Date(form.value.startTime);
    const end = new Date(start.getTime() + durationMs);
    return {
      payload: {
        title: form.value.title || undefined,
        description: form.value.description || null,
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        gameId: form.value.gameId || null,
      },
    };
  }

  return { form, gameOptions, selectedGame, computedEndTime, validate, toLocalDatetime };
}
