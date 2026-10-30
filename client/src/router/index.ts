import { createRouter, createWebHistory } from 'vue-router';
import { buildRoutes } from '../config/navigation';

const router = createRouter({
  history: createWebHistory(),
  routes: buildRoutes(),
});

export default router;
