/**
 * Centralized navigation & route configuration.
 *
 * Single source of truth for both the navbar and the Vue Router.
 * - Set `nav: true` to show a route in the left navbar links.
 * - Set `nav: false` for routes that exist but shouldn't appear in the navbar.
 * - The `component` and `name` fields feed directly into the router.
 */

import type { RouteRecordRaw } from 'vue-router';
import HomeView from '../views/HomeView.vue';

export interface NavItem {
  /** Route path */
  path: string;
  /** Route name (for programmatic navigation) */
  name: string;
  /** Lazy-loaded component (eager for HomeView) */
  component: RouteRecordRaw['component'];
  /** Display label for navbar */
  label: string;
  /** Whether to show this item in the left navbar links */
  nav: boolean;
}

export const navItems: NavItem[] = [
  { path: '/', name: 'home', component: HomeView, label: 'Home', nav: false },
  { path: '/login', name: 'login', component: () => import('../views/LoginView.vue'), label: 'Login', nav: false },
  { path: '/games', name: 'games', component: () => import('../views/GamesView.vue'), label: 'Games', nav: true },
  { path: '/games/:id', name: 'game-detail', component: () => import('../views/GameDetailView.vue'), label: '', nav: false },
  { path: '/games/new', name: 'game-create', component: () => import('../views/GameCreateView.vue'), label: '', nav: false },
  { path: '/games/:id/edit', name: 'game-edit', component: () => import('../views/GameEditView.vue'), label: '', nav: false },
  { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('../views/NotFoundView.vue'), label: '', nav: false },
];

/** Build Vue Router routes from the nav items (excludes navbar-only metadata) */
export function buildRoutes(): RouteRecordRaw[] {
  return navItems.map(({ path, name, component }) => ({
    path,
    name,
    component,
  })) as RouteRecordRaw[];
}
