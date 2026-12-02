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
router.beforeEach(async (to, from) => {
  const auth = useAuthStore();
  if (!auth.loaded) {
    await auth.loadUser();
  }
  if (to.name === 'login' && !to.query.desktop && to.query.local !== '1' && to.query.cloud_error !== '1' && to.query.cloud_checked !== '1') {
    if (auth.user) return { name: 'home' };
    await auth.loadConfig().catch(() => undefined);
    if (auth.goToCloudSignIn()) return false;
  }
  if (!from.name && to.name === 'home' && to.query.cloud_checked !== '1') {
    if (auth.user) {
      if (await auth.shareCloudSession()) return false;
    } else {
      await auth.loadConfig().catch(() => undefined);
      if (auth.tryCloudAutoSignIn()) return false;
    }
  }
  if (to.name === 'admin-integrations' || to.name === 'admin-cloud' ||
      to.name === 'file-create' || to.name === 'file-import' || to.name === 'file-edit') {
    if (!auth.user) return { name: 'login' };
    if (auth.user.role !== 'admin') return { name: 'home' };
  }
  if (auth.user?.role === 'admin' && auth.user.integrationSetupRequired &&
      to.name !== 'admin-integrations' && to.name !== 'accounts' && to.name !== 'login-local' &&
      !(to.name === 'login' && to.query.desktop)) {
    return { name: 'admin-integrations' };
  }
});

export default router;
