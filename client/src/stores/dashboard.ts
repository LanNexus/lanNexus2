import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as dashboardApi from '../api/dashboard';
import type { DashboardData } from '../api/dashboard';
import { wsService } from '../services/websocket';

export const useDashboardStore = defineStore('dashboard', () => {
  const data = ref<DashboardData | null>(null);

  wsService.on('session:started', fetchDashboard);
  wsService.on('session:ended', fetchDashboard);
  wsService.on('session:updated', fetchDashboard);
  wsService.on('connection:ready', fetchDashboard);
  wsService.on('activity:created', fetchDashboard);
  wsService.on('activity:updated', fetchDashboard);
  wsService.on('activity:deleted', fetchDashboard);

  async function fetchDashboard() {
    try {
      data.value = await dashboardApi.getDashboard();
    } catch {
      // keep stale data
    }
  }

  return { data, fetchDashboard };
});
