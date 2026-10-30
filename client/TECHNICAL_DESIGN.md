# lanNexus2 Client — Technical Design Document

> **Version**: 1.0
> **Status**: Scaffolded
> **Stack**: Vue 3 + Vite + TypeScript + Axios + daisyUI + Vue Router

---

## Table of Contents

1. Project Structure
2. Routing Strategy
3. State Management
4. API Layer
5. Authentication
6. UI Framework
7. Development Workflow

---

## 1. Project Structure

```
client/
├── index.html                 # Entry HTML
├── package.json               # Dependencies and scripts
├── vite.config.ts             # Vite config with dev proxy
├── tailwind.config.js         # Tailwind + daisyUI theme config
├── postcss.config.js          # PostCSS plugins
├── tsconfig.json              # TypeScript config (app)
├── tsconfig.node.json         # TypeScript config (vite config)
└── src/
    ├── main.ts                # App entry — mounts Vue + router
    ├── App.vue                # Root layout — navbar + router-view
    ├── env.d.ts               # Vite/Vue type declarations
    ├── assets/
    │   └── main.css           # Tailwind directives
    ├── api/
    │   ├── axios.ts           # Axios instance (proxy + cookies)
    │   ├── auth.ts            # Auth API calls (login/register/logout/me)
    │   └── games.ts           # Games API calls (CRUD + upload)
    ├── composables/
    │   └── useAuth.ts         # Local auth state (user, loading, actions)
    ├── router/
    │   └── index.ts           # Vue Router config
    └── views/
        ├── HomeView.vue       # Landing page
        ├── LoginView.vue      # Login + register form
        ├── GamesView.vue      # Game list with search/pagination
        └── GameDetailView.vue # Single game view
```

### Rationale

- **`src/api/`** — All API concerns isolated here. Each domain has a file with typed request/response functions.
- **`src/composables/`** — Vue 3 composables for reusable reactive state. `useAuth` holds the current user globally.
- **`src/views/`** — Route-level components. Lazy-loaded via `() => import(...)` for code splitting.
- **`App.vue`** — Root shell with navbar, auth state initialization, and `<router-view>`.

---

## 2. Routing Strategy

Uses Vue Router with HTML5 history mode. Routes are defined in `src/router/index.ts`.

| Route | Component | Auth | Description |
|---|---|---|---|
| `/` | `HomeView` | No | Landing page |
| `/login` | `LoginView` | No | Login + register |
| `/games` | `GamesView` | No | Game list (search, paginated) |
| `/games/:id` | `GameDetailView` | No | Single game detail |

Non-route components (e.g., create/edit forms) are accessed via route params or modal/drawer patterns.

---

## 3. State Management

**No global store (Pinia/Vuex).** All state is local via Vue 3 composables and `ref()`.

- **`useAuth`** — The only global composable. Created once in `App.vue`, shared via provide/inject or re-created per component.
- **Page-level state** — Each view uses local `ref()` for its own data (game list, form fields, loading state).
- **Why no Pinia?** — The app is small and primarily CRUD. Auth is the only cross-cutting state, and a simple composable suffices. Add Pinia when state sharing becomes painful.

---

## 4. API Layer

### Axios Configuration

```ts
baseURL: '/api/v1'
withCredentials: true    // sends session cookies
```

### Dev Proxy

Vite proxies `/api` and `/uploads` to `http://localhost:3000` so no CORS issues in development.

### Typed API Functions

Each backend endpoint maps to a typed async function:

```ts
// auth.ts
login(email, password)        → Promise<AuthUser>
register(email, password, ?displayName) → Promise<AuthUser>
logout()                      → Promise<void>
me()                          → Promise<AuthUser>

// games.ts
listGames(params?)            → Promise<PaginatedGames>
getGame(id)                   → Promise<Game>
createGame(payload)           → Promise<Game>
updateGame(id, payload)       → Promise<Game>
deleteGame(id)                → Promise<void>
uploadGameImages(files)       → Promise<Record<string, string>>
```

Error handling: Axios throws on non-2xx. The error object includes `err.response.data.message` for backend error messages.

---

## 5. Authentication

**Cookie-based sessions.** The backend sets an httpOnly session cookie on login. The frontend does not manage tokens.

### Flow

1. User submits login → backend validates → sets cookie → returns user object
2. All subsequent requests include the cookie automatically (`withCredentials: true`)
3. On app mount, `useAuth.loadUser()` calls `/auth/me` to check if a session exists
4. Logout calls `/auth/logout` → backend clears cookie → frontend clears local state

### Auth State

```ts
const user = ref<AuthUser | null>(null);
const loading = ref(false);
```

- `user === null` && `!loading` → logged out
- `user !== null` → logged in
- `loading === true` → checking session

---

## 6. UI Framework

**daisyUI** on top of Tailwind CSS.

- Utility-first styling via Tailwind classes
- Pre-built components (buttons, cards, forms, modals) via daisyUI
- Light/dark theme support via daisyUI themes
- No custom CSS needed for standard UI patterns

Component class examples:
- `btn btn-primary` — primary button
- `card bg-base-100 shadow-xl` — card container
- `input input-bordered` — text input
- `badge badge-success` — status badge

---

## 7. Development Workflow

```bash
# Install dependencies
cd client && npm install

# Start dev server (proxies to backend at :3000)
npm run dev
# → http://localhost:5173

# Type check
npm run typecheck

# Production build
npm run build
```

### Environment

No `.env` file needed for development — the Vite proxy handles backend routing. For production builds, set `VITE_API_BASE_URL` if the API is not served from the same origin.

---

## 8. Future Considerations

- **Pinia** — Add if state sharing across components becomes complex
- **Form validation** — Client-side validation with VeeValidate or manual Zod
- **File upload UI** — Drag-and-drop component for game image uploads
- **Admin panel** — Create/edit game forms with image previews
- **WebSocket** — Real-time features (game status, notifications)
