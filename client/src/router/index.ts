import { createRouter, createWebHistory } from 'vue-router';
import { buildRoutes } from '../config/navigation';
import { useAuthStore } from '../stores/auth';

const router = createRouter({
  history: createWebHistory(),
  routes: buildRoutes(),
});

// Resolve the session before the first view mounts. Per-view admin guards read
// `auth.user` in `onMounted`, which runs before App's own `onMounted`; without
// this they would see the initial `null` user on a hard refresh and redirect a
// logged-in admin away from the page.
router.beforeEach(async () => {
  const auth = useAuthStore();
  if (!auth.loaded) {
    await auth.loadUser();
  }
});

export default router;
