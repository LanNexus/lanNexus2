# lanNexus2 — Product Requirements Document (PRD)

> **Version**: 1.0
> **Date**: October 31, 2026
> **Status**: Draft
> **Stack**: Bun + Express + Drizzle ORM + SQLite + TypeScript (server) · Electron (desktop client) · Vue 3 (web admin) · REST API (mobile)

---

## 1. Overview & Vision

**lanNexus2** is a cross-platform LAN game launcher that lets people discover, join, and play multiplayer games over a local network. Think of it as the digital equivalent of setting up a LAN party — a central hub that organizes games, manages players, and runs the event.

The system has four surfaces:

| Surface | Platform | Audience |
|---------|----------|----------|
| **Web Admin Panel** | Vue 3 browser app | Admins & event organizers |
| **Desktop Client** | Electron (Win/Mac/Linux) | Game hosts & players |
| **REST API** | Express HTTP server | Mobile app, desktop client, kiosk |
| **Kiosk Mode** | Browser fullscreen | Public displays at events |

### Goal

Make it trivial to set up a LAN gaming event: one person runs the host server, everyone else joins from their device, and games are coordinated without internet or complex networking.

---

## 2. User Roles

### 2.1 Admin
- Full access to the web admin panel
- Manages games library, users, system settings
- Configures kiosk displays and event parameters
- Can moderate sessions, kick players, end games

### 2.2 Host
- Runs the desktop client
- Creates and starts game sessions
- Chooses which game, sets player limits, configures rules
- Can invite players or make the session open

### 2.3 Player
- Joins game sessions via desktop client, browser, or mobile
- Browses available games and active sessions
- Tracks their own stats and history
- Can chat with other players

### 2.4 Guest
- No account required — enters a display name on entry
- Can browse games and join open sessions
- Limited to gameplay features only (no stats, no admin)
- Session data not persisted after they leave

### 2.5 Kiosk (system role)
- Read-only display surface
- Shows active sessions, leaderboards, upcoming games
- No interactive login — cycles through configured views

---

## 3. Assumptions

> These are reasonable defaults. Flag any that don't match your vision and I'll update.

| # | Assumption | Rationale |
|---|-----------|-----------|
| A1 | **Games are external executables** — the launcher coordinates sessions but doesn't run the game binaries itself | Most LAN games are native executables; streaming adds huge complexity |
| A2 | **Desktop client is host-facing** — players primarily join via browser/mobile | Reduces friction; only the organizer needs to install software |
| A3 | **Mobile app is a companion** — browse, join, chat, controller mode — not full gameplay | Phones aren't primary gaming devices for LAN parties |
| A4 | **Username-only for players** — no password required for guests | LAN parties need zero-friction join flow |
| A5 | **Accounts for hosts/admins only** — persistent identity for people who manage the system | Stats and management need continuity |
| A6 | **Single server instance per LAN** — one host runs the server; all clients connect to it | Simplifies networking; multi-server adds discovery complexity |
| A7 | **Real-time + turn-based games both supported** — launcher provides session management, games handle their own networking | Don't limit the game types |
| A8 | **Games are configured by admin** — metadata, executable paths, player counts, images | Centralized game library prevents per-host setup |

---

## 4. Component: Web Admin Panel

### 4.1 Game Management

- **CRUD operations** on games library
- Fields: name, description, cover image, screenshots, type (real-time / turn-based / both), min/max players, estimated duration, category/tags
- Configure executable path(s) per platform (Windows .exe, macOS .app, Linux binary)
- Set game status: `active` / `disabled` / `coming_soon`
- Upload and manage game images
- Search and filter games by name, category, status, player count

### 4.2 Session Management

- View all active and recent game sessions
- See session details: game, host, player list, start time, status
- Force-end a session
- Kick a player from a session
- View session history with filters (by game, by host, by date)

### 4.3 User Management

- View all registered users
- Promote/demote roles (guest → player → host → admin)
- Ban/unban users
- View user activity and session history
- Merge guest sessions into a registered account

### 4.4 System Settings

- Server configuration (port, session timeouts, max concurrent sessions)
- Kiosk display configuration (rotation interval, visible views, branding)
- Default game categories and tags
- Welcome message / event name display

### 4.5 Analytics Dashboard

- Total sessions played
- Most popular games
- Peak concurrent players
- Session duration averages
- Player retention (returning vs. one-time)

---

## 5. Component: Desktop Client (Electron)

### 5.1 Session Creation

- Browse the games library
- Click "Host Game" → configure session (player limit, privacy, optional password)
- Launch the game executable on the host machine
- Session appears in the lobby for others to join

### 5.2 Session Lobby

- Browse open game sessions with filters (game, host, player count, has open slots)
- See who's in each session
- Join an open session with one click
- Chat with players in the lobby

### 5.3 During Game

- Overlay showing session info (players, elapsed time)
- Quick actions: mute chat, report issue, leave session
- Host controls: add/remove players, end session early, change settings

### 5.4 Notifications

- Someone joins your session
- A friend starts a hosting session
- Session is about to start (for scheduled events)
- You've been invited to a private session

### 5.5 Offline / Local Mode

- Cache games library for browsing without connection
- Queue session requests that sync when reconnected
- View personal stats and history

---

## 6. Component: REST API (Mobile & Desktop)

### 6.1 Auth Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/auth/register` | Create account (email, password, displayName) |
| POST | `/auth/login` | Log in (sets session cookie) |
| POST | `/auth/logout` | Clear session |
| GET | `/auth/me` | Current user info |
| POST | `/auth/guest` | Create guest session (displayName only, returns cookie) |

### 6.2 Games Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/games` | No | List games (paginated, filterable) |
| GET | `/games/:id` | No | Game detail |
| POST | `/games` | Admin | Create game |
| PATCH | `/games/:id` | Admin | Update game |
| DELETE | `/games/:id` | Admin | Delete game |
| POST | `/games/upload` | Admin | Upload game images |

### 6.3 Sessions Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/sessions` | No | List active/recent sessions (filterable) |
| GET | `/sessions/:id` | No | Session detail with player list |
| POST | `/sessions` | Host+ | Create a new session |
| POST | `/sessions/:id/join` | Player+ | Join a session |
| POST | `/sessions/:id/leave` | Player+ | Leave a session |
| DELETE | `/sessions/:id` | Host/Admin | End a session |
| POST | `/sessions/:id/invite` | Host | Invite a player to private session |
| GET | `/sessions/:id/messages` | Session member | Get chat history |
| POST | `/sessions/:id/messages` | Session member | Send chat message |

### 6.4 Users Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/users` | Admin | List users |
| GET | `/users/:id` | Self/Admin | User profile |
| PATCH | `/users/:id` | Self/Admin | Update profile |
| GET | `/users/:id/stats` | Self/Admin | Player statistics |
| GET | `/users/:id/sessions` | Self/Admin | Session history |

### 6.5 System Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/health` | No | Health check |
| GET | `/system/settings` | Admin | Get system config |
| PATCH | `/system/settings` | Admin | Update system config |
| GET | `/system/stats` | Admin | Server analytics |

---

## 7. Component: Kiosk Mode

### 7.1 Views (configurable rotation)

| View | Shows |
|------|-------|
| **Active Sessions** | Currently running games with player counts and elapsed time |
| **Leaderboard** | Top players by wins/score for the current event |
| **Upcoming** | Scheduled sessions starting soon |
| **Games Library** | Browse available games with images and descriptions |
| **Event Info** | Event name, rules, WiFi info, welcome message |

### 7.2 Kiosk Configuration

- Rotation interval (seconds) between views
- Which views are enabled
- Branding: logo, colors, event name
- Auto-refresh interval for live data
- Lock mode: no touch interaction vs. allow browsing

### 7.3 Display Behavior

- Opens fullscreen in browser (kiosk-friendly)
- URL: `/kiosk?display=<id>` for multi-kiosk setups
- Falls back to a "waiting for sessions" screen when no activity
- Graceful reconnection if server drops

---

## 8. Functional Requirements

### FR-1: Game Discovery
Users can browse the games library with search, filter by category/type/player count, and see detailed game information including screenshots.

### FR-2: Session Hosting
A host can start a game session, configure its parameters, and the session becomes visible in the lobby for others to join.

### FR-3: Session Joining
Players can see open sessions and join with one click. Private sessions require an invite or password.

### FR-4: Guest Access
Anyone on the LAN can enter a display name and immediately join without creating an account.

### FR-5: Chat
Players in a session and lobby can send real-time chat messages. Chat persists for the session duration.

### FR-6: Session Lifecycle
Sessions progress through states: `lobby` → `starting` → `active` → `ended`. Hosts can force-end at any time.

### FR-7: Kiosk Display
A fullscreen browser view that cycles through configured displays showing live event data.

### FR-8: Multi-game Support
Multiple game sessions can run concurrently on the same LAN, each independent.

### FR-9: Player Stats
Registered users accumulate stats (games played, wins, time played, favorite games) visible on their profile.

### FR-10: Admin Oversight
Admins can moderate sessions, manage users, configure games, and view analytics from the web panel.

---

## 9. Non-Functional Requirements

### NFR-1: Performance
- API responses under 200ms for standard queries
- Support at least 50 concurrent WebSocket/real-time connections (chat, session updates)
- Kiosk data refreshes within 5 seconds of state change

### NFR-2: Reliability
- Server must handle unexpected client disconnections gracefully
- Session state persists if a player drops (rejoin within timeout window)
- Guest sessions auto-cleanup on disconnect

### NFR-3: Security
- Session tokens hashed before DB storage
- Argon2id password hashing
- Admin endpoints require admin role
- Host controls restricted to session owner
- Rate limiting on auth endpoints

### NFR-4: Cross-Platform
- Desktop client: Windows 10+, macOS 12+, Ubuntu 20.04+
- Web admin: Chrome, Firefox, Safari, Edge (last 2 versions)
- Mobile API: iOS 15+, Android 12+ (via client app or PWA)

### NFR-5: Offline Resilience
- Desktop client caches game library for offline browsing
- Queued actions sync when connection restored
- Clear messaging when server is unreachable

---

## 10. Database Entities (Key)

```
users            — id, email, passwordHash, displayName, role, createdAt, updatedAt
guests           — id (session-based), displayName, createdAt
games            — id (UUID), name, description, type, minPlayers, maxPlayers,
                   executablePaths (JSON), images (JSON), category, status, createdAt
sessions         — id (UUID), gameId, hostId, status, maxPlayers, isPrivate,
                   password (optional), startedAt, endedAt, createdAt
session_players  — sessionId, userId/guestId, joinedAt, leftAt, score
messages         — id, sessionId, senderId, content, createdAt
kiosk_displays   — id, name, config (JSON), rotationInterval, enabledViews (JSON)
system_settings  — key, value, updatedAt
```

---

## 11. Out of Scope (v1)

| Feature | Why |
|---------|-----|
| Internet/multi-LAN play | LAN-only is the core premise |
| Game streaming / remote play | Too complex for v1 |
| In-app game store / downloads | Games are pre-installed or user-provided |
| Voice chat | Use Discord/Party chat separately |
| Matchmaking / skill-based pairing | LAN parties are social, not competitive matchmaking |
| Spectator mode beyond kiosk | Kiosk covers the public display need |
| Plugin system for game integrations | v1 uses generic executable launching |

---

## 12. Future Considerations (Not v1)

- **Scheduled events** — calendar of games with sign-ups
- **Tournament brackets** — elimination rounds, seeding, bracket visualization
- **Game server hosting** — for games that need a dedicated server process
- **QR code join** — scan to join a session from mobile
- **Discord/Telegram bot integration** — session notifications to external platforms
- **Theme engine** — customize kiosk and admin panel appearance per event
- **Multiple host servers** — for larger venues with multiple rooms
- **Game result submission** — players report outcomes for stats tracking
