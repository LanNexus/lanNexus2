# Bruno API Collection

This folder contains a [Bruno](https://www.usebruno.com/) API collection for testing the lanNexus2 backend.

## Setup

1. Open Bruno
2. Click **Open Collection** → navigate to this `bruno/` folder
3. Select the **Local Development** environment (bottom-right dropdown)

## Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/v1/auth/register` | None | Create account + auto-login |
| POST | `/api/v1/auth/login` | None | Login, sets session cookie |
| POST | `/api/v1/auth/logout` | Session | Clear session cookie |
| GET | `/api/v1/auth/me` | Session | Get current user profile |

## Workflow

1. **Register** → creates user, returns `Set-Cookie` header with session token
2. **Me** → Bruno auto-sends the cookie from step 1, returns user profile
3. **Logout** → clears session
4. **Login** → re-authenticates with email/password

## Environments

- **Local Development** — `http://localhost:3000` (default dev server)
- Add a production environment by duplicating the `.bru` file and changing `baseUrl`
