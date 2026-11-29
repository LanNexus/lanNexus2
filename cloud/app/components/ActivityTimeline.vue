<script setup lang="ts">
import type { ScheduledActivity } from '#shared/catalog';

const props = defineProps<{ activities: ScheduledActivity[]; startDate?: string; endDate?: string }>();

function utcDay(value?: string) {
  return value ? Math.floor(Date.parse(value) / 86_400_000) : undefined;
}

const timeline = computed(() => {
  const rows = props.activities.map(activity => ({
    activity,
    startDay: utcDay(activity.startTime),
    endDay: utcDay(activity.endTime),
  }));
  const dates = [
    utcDay(props.startDate),
    utcDay(props.endDate),
    ...rows.flatMap(({ startDay, endDay }) => [startDay, endDay]),
  ].filter(day => day !== undefined);
  const firstDay = Math.min(...dates);
  const multipleDays = Math.max(...dates) > firstDay;
  const groups = new Map<number | undefined, typeof rows>();
  for (const row of rows) {
    const day = multipleDays ? row.startDay ?? row.endDay : undefined;
    const group = groups.get(day) ?? [];
    group.push(row);
    groups.set(day, group);
  }
  const ordered = [...groups].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity));
  return { firstDay, multipleDays, groups: ordered };
});
</script>

<template>
  <p v-if="!activities.length" class="text-sm text-base-content/70">No activities scheduled.</p>
  <div v-else class="space-y-5">
    <div v-for="[day, rows] in timeline.groups" :key="day ?? 'undated'">
      <p v-if="day !== undefined" class="mb-2 text-sm font-bold">Day {{ day - timeline.firstDay + 1 }}</p>
      <ol class="ml-1.5 border-s-2 border-primary/25">
        <li
          v-for="({ activity, endDay }, index) in rows"
          :key="index"
          class="relative grid gap-2 py-3 ps-6 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-5"
        >
          <span aria-hidden="true" class="absolute -start-[7px] top-5 size-3 rounded-full bg-primary" />
          <div v-if="activity.startTime || activity.endTime" class="space-y-1 text-sm tabular-nums">
            <p v-if="activity.startTime" class="font-semibold">
              Start <NuxtTime :datetime="activity.startTime" locale="en" time-zone="UTC" hour="2-digit" minute="2-digit" hour-cycle="h23" />
            </p>
            <p v-if="activity.endTime" class="text-base-content/75">
              End <NuxtTime :datetime="activity.endTime" locale="en" time-zone="UTC" hour="2-digit" minute="2-digit" hour-cycle="h23" />
              <span v-if="timeline.multipleDays && endDay !== undefined && endDay !== day">
                · Day {{ endDay - timeline.firstDay + 1 }}
              </span>
            </p>
          </div>
          <p v-else class="text-sm text-base-content/70">Time not available</p>
          <div class="flex items-start gap-3">
            <img
              v-if="activity.gameIcon"
              :src="activity.gameIcon.imageUrl"
              :alt="activity.gameIcon.name"
              :title="activity.gameIcon.name"
              class="size-9 shrink-0 rounded-md object-contain"
              loading="lazy"
            />
            <div class="min-w-0">
              <p class="font-semibold wrap-anywhere">{{ activity.name }}</p>
              <p v-if="activity.description" class="mt-1 wrap-anywhere whitespace-pre-wrap text-base-content/80">
                {{ activity.description }}
              </p>
            </div>
          </div>
        </li>
      </ol>
    </div>
  </div>
</template>
