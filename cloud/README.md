# LanNexus Cloud

Cloud runs separately from the LAN Nexus server and web client. For local development:

```sh
cd cloud
bun install
bun run dev
```

The homepage is at `http://localhost:8080`.

## Shared sign-in for a LAN

1. Set `NUXT_IDENTITY_PATH` to a persistent private SQLite path, for example `./data/identity.sqlite`, and run Cloud with Bun. With the setting unset, Cloud accounts are disabled. Use HTTPS for both the Cloud and LAN websites when users send a shared password.
2. On a fresh LAN installation, create a local recovery administrator before pairing. From `cloud/` with the same database path, run `bun scripts/identity.ts pair "My LAN"`. Set `CLOUD_IDENTITY_URL=https://cloud.example.com` and `CLOUD_IDENTITY_TOKEN` to the printed token on the LAN server, then restart the LAN server. This token is separate from catalog publishing. HTTP is accepted for the Cloud connection only on loopback for development. Once paired, new accounts must be created on Cloud; existing local sign-in methods still work.
3. Users create an account on Cloud at `/account` with a username, display name, email, and password. Cloud administrators grant LAN access by running `bun scripts/identity.ts enroll "My LAN" alice`; there is no enrollment step for users. The LAN syncs enabled, enrolled accounts automatically, including accounts that have never signed in there. Check **Admin > Cloud** for the cached account count and last successful sync before going offline.
4. To keep an existing LAN account and its history, use **Link an existing LAN account** on Cloud to generate a one-time code, then enter it under **Account Settings > Cloud account** while signed in as the existing LAN user. Do this before using the Cloud username to sign in to that LAN for the first time. Linking preserves the local ID, roles, and memberships and replaces the old local password. Keep a separate local recovery administrator.

The LAN has two sign-in modes. Without a Cloud pairing, `/login` shows local sign-in. With a pairing and an online Cloud, `/login` goes directly to Cloud and returns the browser to the LAN with a local session. When Cloud is unreachable or the handoff fails, `/login` offers the shared password form. Administrators can go directly to `/login/local` to use their existing local credentials, regardless of Cloud availability. The LAN's `APP_URL` (or `FRONTEND_URL` override) must be the browser-accessible HTTPS origin and must route the API as well as the web client. Loopback HTTP is supported for development.

In the same browser, opening the LAN home page checks for an existing Cloud session automatically. Signing in on the LAN with a shared password also opens a Cloud session when Cloud is reachable; an offline sign-in can complete this on a later visit to the LAN home page. Each site issues its own session. A LAN-only account does not create a Cloud session, and an existing Cloud session for another account is kept. Explicit LAN sign-out suppresses automatic sign-in from the home page in that tab until the user signs in again.

Username, display name, contact email, avatar settings, theme, and password changes sync both ways. Local roles, memberships, and play history stay on the LAN. Already-synced users can sign in and edit their shared profile offline, including across a LAN server restart. An offline username edit is queued; keep using the old username until Cloud confirms the new one. The LAN retries sync every 10 seconds. Changes to separate fields can merge. If Cloud has changed the same field or the requested username is taken, Cloud keeps its value and the LAN shows the conflict in Account Settings. If a received password update changes which password works on the LAN, the LAN ends that account's existing sessions. Contact email is for the shared profile; it does not link accounts or replace the Cloud username for sign-in.

To remove access to one LAN, run `bun scripts/identity.ts unenroll "My LAN" alice`. To disable a shared account everywhere, run `bun scripts/identity.ts disable alice`; use `enable alice` to restore it. Connected LANs apply those changes on their next sync. A disconnected LAN still accepts its last usable credentials until it receives the update. New enrollment and linking an existing account require Cloud connectivity. Offline sign-in is available in the LAN web app.

Deleting a Cloud-linked user in the LAN's **Admin > Users** removes their local account immediately and queues the Cloud removal for the next successful sync. If they are enrolled only on that LAN, Cloud deletes the account, its sessions, and its Discord link. If they are enrolled on another LAN, Cloud revokes access to the deleting LAN and keeps the account for the other LAN. Install the Cloud update before the LAN update. Accounts already removed from LAN enrollment, and old direct database deletions, are not retroactively deleted from Cloud.

The LAN holds Argon2id password verifiers for its enrolled accounts and can submit their profile and password changes. Pair only trusted LANs, protect both databases and the per-LAN token, and back up the Cloud database. `bun scripts/identity.ts rotate "My LAN"` replaces the token while preserving enrollment; update the LAN environment and restart it. One Cloud origin and pairing are pinned to each LAN database. Use `bun run build` then `bun test test/identity.test.ts` from `cloud/` to test reconnect, conflicts, and revocation against temporary Cloud and LAN databases (install both services' dependencies first).

### Cloud Discord sign-in

1. After updating both apps, pair the LAN for shared sign-in and configure **Admin > Cloud** for the same Cloud origin.
2. In **Admin > Integrations > Cloud Discord**, enter a Discord application's ID and secret. Add the displayed Cloud callback (`https://<cloud-host>/api/identity/discord/callback`) to the application's **OAuth2 > Redirects** in the Discord Developer Portal, then save.
3. Under **Admin > Cloud**, select **Push to Cloud**. The push publishes Discord credentials separately from the catalog using both the catalog and LAN pairing tokens. Clearing both fields and pushing again disables Discord sign-in while retaining existing links.
4. Select **Continue with Discord** on Cloud or when a paired LAN sends you to Cloud. On first sign-in with a verified Discord email, Cloud creates an account unless the username or email is already in use. If it is, sign in to your existing Cloud account and choose **Link Discord** to keep your LAN access, or explicitly choose to create a separate account. A name or email match alone never links accounts. New Discord users can set a Cloud password for offline LAN sign-in. LAN access still requires administrator approval.

## Pair a LAN Nexus server

Generate a dedicated token:

```sh
bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"))'
```

1. Set `NUXT_CATALOG_TOKEN` to that value in `cloud/.env` for development, or in the Cloud process environment for production.
2. Restart Cloud so it loads the token. In the LAN Nexus web client, sign in as an administrator and open **Admin > Cloud**.
3. Enter the Cloud URL and the same token, then select **Save connection** and **Push to Cloud**. Use HTTPS for a remote Cloud app; HTTP is allowed for loopback development only. No LAN Nexus restart is needed after saving.

Previously configured `CLOUD_URL` and `CLOUD_PUSH_TOKEN` environment values are used until you first save the connection in the admin page. Changing the URL clears the saved token unless you enter a replacement.

Cloud stores one catalog per deployment. Each push replaces that catalog, including removing entries and artwork no longer shared by the LAN server. It contains names and descriptions for published games, servers linked to those games, events, and activities. One image per published game is included, preferring its card image and falling back to header, hero, icon, then logo. Linked servers use the same Cloud-hosted image. Missing or unreadable artwork leaves a text-only card. Draft games and their servers are excluded. Pushes are manual.

The LAN name and logo from **Admin > Branding** are included on each push. The website uses the logo and keeps the LAN name in the authenticated catalog data. The homepage carousel shows the published games linked to the next event’s activities in schedule order, once per game. Activities without a linked game are skipped. The carousel uses each game's hero art and logo when available, and the homepage falls back to the LAN logo if the next event has no linked published games. Push again after editing the event schedule or upgrading an older snapshot. Activities appear on the Events page. The full game and server lists are only available through the authenticated catalog API. The pages read the latest pushed snapshot when loaded. Use `NUXT_CATALOG_VISIBILITY=local` for development on localhost; keep the dev server bound to localhost in this mode. The default `private` hides pushed content and disables browsing. Set `NUXT_CATALOG_VISIBILITY=public` only if the logo, featured games, events, and activities should be visible to any visitor.

`GET /api/v1/catalog` on Cloud retrieves the latest snapshot with `Authorization: Bearer <token>`. The same token is required by `PUT /api/v1/catalog`, which accepts JSON with a `Content-Length` header, up to 10,000 entries per category, 4 MiB of metadata, and 32 MiB of unique artwork (5 MiB per game image, 17 MiB for the branding logo). Allow up to 48 MiB for the JSON request, including base64 encoding, at any reverse proxy. A catalog over these limits is rejected rather than truncated. Older snapshots remain readable and use generic branding until another push. The catalog API requires the token in every visibility mode; the image URLs use the same visibility setting as the catalog pages.

The snapshot is stored in `./data/cloud-catalog.json` relative to Cloud's working directory. For production, set `NUXT_CATALOG_PATH` to a persistent private location and terminate HTTPS before forwarding requests to Nitro. To run the built app on port 8080, use `NITRO_PORT=8080 bun .output/server/index.mjs` from `cloud/`.

The Events page lists upcoming and current events first, with ended events in a separate **Past events** section. Open an event to see its venue, ticket options, and chronological activity timeline. Dates and times are shown in UTC. Ticket types entered in the LAN Nexus event form also appear on homepage cards. A ticket can have a fixed price or use pay-what-you-want pricing. A blank or zero suggested price displays as Free. Existing price text stays visible until you replace it with ticket types or remove it in the event form. Game icons appear on linked activities and in the homepage’s event previews when available. Activities without an event are available under **Other activities**.

## Ticket reservations

Update Cloud and the LAN server, add ticket types in the LAN event form, then use **Admin > Cloud > Push to Cloud**. The new push supplies the event IDs needed for ordering. Reservations require Cloud accounts and a browsable catalog. Events with only legacy price text, and events that have ended, do not accept reservations.

On Cloud, sign in, select an event from **Events**, and pick ticket quantities on its page. Each account can make one reservation of up to 20 tickets per event. **My ticket orders** shows the saved confirmation and ticket details even if the catalog changes. Reservations do not collect payments or track remaining inventory; there is no online cancellation or editing.

Cloud operators can run `bun scripts/ticket-orders.ts [event-id]` from `cloud/` with the same `NUXT_IDENTITY_PATH` as the Cloud process to view orders and the reserving usernames. Omitting the event ID lists all orders. Orders are stored in the Cloud identity database; deleting an account also deletes its orders.

### Sync reservations to a LAN

Update Cloud and the LAN app, then restart the LAN server so it applies the ticket orders database migration. Configure **Admin > Cloud** on the LAN as for catalog publishing. On the local event page, a moderator or administrator can select **Sync Cloud tickets**. The LAN uses the configured catalog token to download reservations for that event ID, including usernames, display names, and ticket quantities. It does not need a shared-sign-in pairing.

The local page lists the last successful sync and remains usable offline. Each successful sync replaces that event's local copy, including removing reservations no longer present in Cloud. If a sync fails, the previous copy stays available. Sync is manual, and it does not change event membership. A changed Cloud URL hides the copy from the previous URL. Each sync supports up to 10,000 reservations and 16 MiB per event.
