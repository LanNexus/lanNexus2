/**
 * Centralized navigation & route configuration.
 *
 * Single source of truth for both the navbar and the Vue Router.
 * - Set `nav: true` to show a route in the left navbar links.
 * - Set `nav: false` for routes that exist but shouldn't appear in the navbar.
 * - The `component` and `name` fields feed directly into the router.
 */

import type { Component } from 'vue';
import type { RouteRecordRaw } from 'vue-router';
import {
  Home,
  LogIn,
  Gamepad2,
  Search,
  Plus,
  Pencil,
  Eye,
  CircleUser,
  Users,
  UserPlus,
  Meh,
  Radio,
  Activity,
  Calendar,
  LayoutDashboard,
  PartyPopper,
  Server,
  ServerCog,
  HardDriveDownload,
  Download,
  Shield,
  CodeXml,
  Settings,
  Cloud,
} from 'lucide-vue-next';
import HomeView from '../views/HomeView.vue';

export interface NavItem {
  /** Route path */
  path: string;
  /** Route name (for programmatic navigation) */
  name: string;
  /** Lazy-loaded component (eager for HomeView). */
  component?: RouteRecordRaw['component'];
  /** Display label for navbar */
  label: string;
  /** Short description shown on the admin index page */
  description?: string;
  /** Whether to show this item in the left navbar links */
  nav: boolean;
  /** Lucide icon component */
  icon: Component;
  /** Only show for admin users (visually separated in navbar) */
  admin?: boolean;
  /** Open this link in a new tab instead of SPA navigation */
  newTab?: boolean;
  /** Pin this nav item to the right side of the desktop navbar */
  align?: 'left' | 'right';
  /** Show only the icon in the navbar, hiding the label */
  iconOnly?: boolean;
}

/**
 * Admin pages, linked from the "Admin" index page at /admin.
 * Kept here (rather than scattered in navItems) so the admin routes stay
 * grouped in one place while remaining real routes.
 */
export const adminPages: NavItem[] = [
  { path: '/admin/integrations', name: 'admin-integrations', component: () => import('../views/IntegrationsView.vue'), label: 'Integrations', description: 'Set up Discord sign-in, game metadata, and artwork providers', nav: false, icon: Settings, admin: true },
  { path: '/admin/cloud', name: 'admin-cloud', component: () => import('../views/AdminCloudView.vue'), label: 'Cloud', description: 'Push the catalog to LanNexus Cloud', nav: false, icon: Cloud, admin: true },
  { path: '/branding', name: 'admin-branding', component: () => import('../views/BrandingView.vue'), label: 'Branding', description: 'Customize the name, slogan, description, and logo', nav: false, icon: Pencil, admin: true },
  { path: '/repos', name: 'repos', component: () => import('../views/ReposView.vue'), label: 'Repositories', description: 'Register and manage remote game repositories', nav: false, icon: HardDriveDownload, admin: true },
  { path: '/repos/games', name: 'repo-games-all', component: () => import('../views/AllRepoGamesView.vue'), label: 'Import from Repository', description: 'Browse and import games from every registered repository', nav: false, icon: Download, admin: true },
  { path: '/agents', name: 'agents', component: () => import('../views/AgentsView.vue'), label: 'Agents', description: 'Monitor and manage host agents', nav: false, icon: Server, admin: true },
  { path: '/users', name: 'admin', component: () => import('../views/AdminView.vue'), label: 'Users', description: 'Manage user accounts and roles', nav: false, icon: Users, admin: true },
  { path: '/ws-events', name: 'admin-ws-events', component: () => import('../views/AdminWsEventsView.vue'), label: 'WS Events', description: 'Inspect live WebSocket events', nav: false, icon: Radio, admin: true },
  { path: '/api-reference', name: 'admin-api-reference', component: () => import('../views/AdminApiReferenceView.vue'), label: 'API Reference', description: 'Browse the HTTP API endpoints', nav: false, icon: CodeXml, admin: true },
];

export const navItems: NavItem[] = [
  { path: '/', name: 'home', component: HomeView, label: 'Home', nav: false, icon: Home },
  { path: '/login', name: 'login', component: () => import('../views/LoginView.vue'), label: 'Login', nav: false, icon: LogIn },
  { path: '/login/local', name: 'login-local', component: () => import('../views/LoginView.vue'), label: 'Local sign-in', nav: false, icon: LogIn },
  { path: '/games', name: 'games', component: () => import('../views/GamesView.vue'), label: 'Games', nav: true, icon: Gamepad2 },
  { path: '/servers', name: 'servers', component: () => import('../views/ServersView.vue'), label: 'Servers', nav: true, icon: ServerCog },
  { path: '/files', name: 'file-library', component: () => import('../views/FileLibraryView.vue'), label: 'File Library', nav: true, icon: Download },
  { path: '/files/new', name: 'file-create', component: () => import('../views/FileLibraryFormView.vue'), label: '', nav: false, icon: Plus },
  { path: '/files/import', name: 'file-import', component: () => import('../views/FileLibraryFormView.vue'), label: '', nav: false, icon: Download },
  { path: '/files/:id/edit', name: 'file-edit', component: () => import('../views/FileLibraryFormView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/files/:id', name: 'file-view', component: () => import('../views/FileLibraryArchiveView.vue'), label: '', nav: false, icon: Eye },
  { path: '/games/add', name: 'game-add', component: () => import('../views/FindGameView.vue'), label: '', nav: false, icon: Search },
  { path: '/games/new', name: 'game-create', component: () => import('../views/GameCreateView.vue'), label: '', nav: false, icon: Plus },
  { path: '/games/:id/edit', name: 'game-edit', component: () => import('../views/GameEditView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/games/:id', name: 'game-detail', component: () => import('../views/GameDetailView.vue'), label: '', nav: false, icon: Eye },
  { path: '/admin', name: 'admin-index', component: () => import('../views/AdminIndexView.vue'), label: 'Admin', nav: true, icon: Shield, admin: true },
  // Admin pages linked from /admin (hidden from the navbar).
  ...adminPages,
  { path: '/repos/new', name: 'repo-create', component: () => import('../views/RepoFormView.vue'), label: '', nav: false, icon: Plus },
  { path: '/repos/:id/edit', name: 'repo-edit', component: () => import('../views/RepoFormView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/repos/:id/games', name: 'repo-games', component: () => import('../views/RepoGamesView.vue'), label: '', nav: false, icon: Eye },
  { path: '/repos/:id/servers', name: 'repo-servers', component: () => import('../views/RepoServersView.vue'), label: '', nav: false, icon: Server },
  { path: '/agents/new', name: 'agent-create', component: () => import('../views/AgentFormView.vue'), label: '', nav: false, icon: Plus },
  { path: '/agents/:id/edit', name: 'agent-edit', component: () => import('../views/AgentFormView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/agents/:id', name: 'agent-detail', component: () => import('../views/AgentDetailView.vue'), label: '', nav: false, icon: Eye },
  { path: '/servers/new', name: 'server-create', component: () => import('../views/ServerFormView.vue'), label: '', nav: false, icon: Plus },
  { path: '/servers/:id/edit', name: 'server-edit', component: () => import('../views/ServerFormView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/servers/:id/configs/:configId/edit', name: 'server-config-edit', component: () => import('../views/ServerConfigEditView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/servers/:id', name: 'server-detail', component: () => import('../views/ServerDetailView.vue'), label: '', nav: false, icon: Eye },
  { path: '/accounts', name: 'accounts', component: () => import('../views/AccountView.vue'), label: 'Account', nav: false, icon: CircleUser },
  { path: '/users/new', name: 'admin-user-create', component: () => import('../views/AdminCreateUserView.vue'), label: '', nav: false, icon: UserPlus },
  { path: '/users/:id/edit', name: 'admin-user-edit', component: () => import('../views/AdminEditUserView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/sessions', name: 'sessions', component: () => import('../views/SessionsView.vue'), label: 'Sessions', nav: true, icon: Activity },
  { path: '/events', name: 'events', component: () => import('../views/EventsView.vue'), label: 'Events', nav: true, icon: PartyPopper },
  { path: '/events/new', name: 'event-create', component: () => import('../views/EventFormView.vue'), label: '', nav: false, icon: Plus },
  { path: '/events/:id/edit', name: 'event-edit', component: () => import('../views/EventFormView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/events/:id', name: 'event-detail', component: () => import('../views/EventDetailView.vue'), label: '', nav: false, icon: Eye },
  { path: '/activities', name: 'activities', component: () => import('../views/ActivitiesView.vue'), label: 'Activities', nav: true, icon: Calendar },
  { path: '/activities/new', name: 'activity-create', component: () => import('../views/ActivityCreateView.vue'), label: '', nav: false, icon: Plus },
  { path: '/activities/:id/edit', name: 'activity-edit', component: () => import('../views/ActivityEditView.vue'), label: '', nav: false, icon: Pencil },
  { path: '/dashboard', name: 'dashboard', component: () => import('../views/DashboardView.vue'), label: 'Dashboard', nav: true, icon: LayoutDashboard, newTab: true, align: 'right', iconOnly: true },
  { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('../views/NotFoundView.vue'), label: '', nav: false, icon: Meh },
];

/**
 * Build Vue Router routes from the nav items.
 * Items with `nav: false` are still registered; the config editor is nested
 * beneath server detail so the underlying page remains mounted.
 */
export function buildRoutes(): RouteRecordRaw[] {
  const editor = navItems.find((item) => item.name === 'server-config-edit')!;
  return navItems.filter((item) => item.name !== 'server-config-edit').map(({ path, name, component }) => ({
    path,
    name,
    component,
    ...(name === 'server-detail' ? {
      children: [{ path: 'configs/:configId/edit', name: editor.name, component: editor.component }],
    } : {}),
  })) as RouteRecordRaw[];
}
