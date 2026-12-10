---
title: Users & auth
description: How apps identify signed-in users with db.me(), auth modes (email code, OIDC, Tailscale), multi-user testing, and app installation.
group: Building apps
order: 6
---

# Users & auth

OpenBelt handles authentication for every app. Pages read the signed-in user from `/sdk.js` instead of building their own login forms or asking users to type their name:

```js
const me = await db.me() // { email, name } when signed in, null when signed out
// writes from a signed-in page set doc.author (email) and doc.authorName automatically
```

> [!NOTE]
> Never build a sign-in form or ask users for their name. OpenBelt redirects signed-out visitors to sign in when email or SSO auth is enabled; show signed-out visitors a read-only view and enforce write access with [Access rules](./rules.md).

- **Verified vs client data:** OpenBelt sets `db.me()`, `doc.author`, `doc.authorName`, `doc.updatedBy`, and `doc.agent` from the session (client headers are stripped). `author` stays the creator forever; `updatedBy` tracks the last writer. Signed-out writes use `"anonymous"`. Over MCP, writes use the token's user and record `agent` (`_meta` `"openbelt/agent"`, `OpenBelt-Agent` header / `openbelt --agent`, or known client like `"claude-code"` / `"codex"`). Anything inside `doc.data` is untrusted client input.
- **Caching:** `db.me()` fetches once per page load; pass `{ refresh: true }` to re-check.
- **Who can reach an app (`deploy_app`'s `reach`):**
  - **Email sign-in / OIDC (hosted prod and public servers):** users sign in with an email code, Google, or company SSO (Okta, Entra ID, Keycloak) and return to the app ([Email sign-in](#email-sign-in), [Sign-in on a public host](#sign-in-on-a-public-host)).
  - **Tailnet:** everyone on the tailnet is signed in as their Tailscale login ([Tailnet](./tailnet.md)); tagged devices (servers, exit nodes) are signed out.
  - **Invite-only workspaces:** only workspace members enter ([People and groups](./people.md)); everyone else sees a refusal page.
  - **Local dev (`bun run dev`):** the owner port signs in as you automatically; the signed-out port (`<port> + 1000`) uses email sign-in.
  - **Local single-user (`OPENBELT_SIGNIN=local`):** loopback-only; every direct request from this computer is signed in automatically as your local user (`<user>@localhost`, workspace admin), matching the MCP token `openbelt-server token` mints. Refuses non-loopback `OPENBELT_BIND` addresses and proxied requests.
- **Testing multiple users:** use preview test people below, never a real person's email.

## Test as several people

In a preview environment, `check_app`'s `people` creates synthetic teammates, each in their own browser already signed in as `<name>@<app>.test` (e.g. `alice` is `"Alice"`). A step's `as` selects whose browser runs it (default: first person). All browsers stay open across steps so one user immediately sees another's live changes. `save` captures an `eval` return value (or matched text for `expect`/`wait`) for later `{{name}}` interpolation.

To test group gates, pass objects with `groups`: `people: [{ "name": "ed", "groups": ["editors"] }, "viv"]` (visible in `caller.groups` inside functions; limited to groups you belong to unless you own every app in the preview or are a workspace admin; cross-app live queries outside the preview see no groups).

<!-- example: polls-people -->

```js
check_app({
  app: "polls",
  preview: "close-rule",
  people: ["alice", "bob", "carol"],
  steps: [
    { as: "alice", action: "fill", selector: "#question", value: "Lunch?" },
    { as: "alice", action: "click", selector: "text=Create poll" },
    {
      as: "alice",
      action: "eval",
      save: "pollId",
      script: "return document.querySelector('.poll').dataset.id",
    },
    { as: "bob", action: "click", selector: ".poll[data-id='{{pollId}}'] .option" },
    { as: "alice", action: "expect", selector: ".poll .votes", text: "1 vote" },
    { as: "carol", action: "expect", selector: "text=Close poll", count: 0 },
    {
      as: "carol",
      action: "eval",
      script:
        "const { db } = await import('/sdk.js'); await db.collection('polls').update('{{pollId}}', { closed: true }).catch(() => {})",
    },
    { as: "carol", action: "expect", status: 403 },
  ],
})
```

- **Per-person output:** step lines and console logs are tagged by person (e.g. `[carol] ok: expect status=403 (PATCH /_db/polls/<id> answered 403 (rules.polls.update))`), and `people` in the report includes each person's final text and controls.
- **Asserting denials:** `expect` with `status` (and no selector) checks that person's latest data request since their previous step (`path` narrows it). Alternatively, `assert: "result.status == 403"` on `eval` treats a thrown SDK error as `result`. Expected denials go to `expectedDenials`; unexpected ones go to `denied` (never `failedRequests`). Always test the 403 write directly, not just a hidden button.
- **Seeding as test people:** pass `as: "alice"` with `preview` to `collection_add`, `collection_update`, and `collection_delete` to write as `alice@<app>.test` under the app's rules.
- **Preview-only:** test people are refused on live apps (403).

## More on test people

- Names are 1-30 lowercase letters, digits, and dashes (up to 5 per check). Using `as: "alice"` without `people` implies `people: ["alice"]`.
- `{{name}}` substitutes verbatim (quote it in scripts: `'{{pollId}}'`); referencing an unsaved variable fails before the check starts.
- Test sessions work only under `/_preview/<env>/` and `/_me?env=<env>`. Without `people`, `check_app`'s browser is always signed out.
- Check sessions are scoped strictly to the checked app and other apps in the same preview you may open; any other host returns 403.

## Who says so

`OPENBELT_SIGNIN` controls how OpenBelt identifies viewers:

| Value       | Who is viewing                                                                      | Typical environments                                            |
| ----------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `email`     | Signed-in via `/signin` email code or OIDC, plus any front-door identity            | Hosted prod (`openbelt.com`), public self-hosted, `bun run dev` |
| `tailscale` | `Tailscale-User-Login` and `Tailscale-User-Name` set by the trusted front door      | `bun run tailnet`, `bun run dev`, an identity-aware proxy       |
| `local`     | Your local OS user (`<user>@localhost`, or `OPENBELT_LOCAL_EMAIL`) on loopback only | `openbelt-server` on your machine (`curl .../server \| sh`)     |

Under `tailscale`, only a trusted front door (loopback proxy like `tailscale serve` / `scripts/lib/frontdoor.ts`, or a remote proxy sending `X-OpenBelt-Front-Door: <OPENBELT_FRONT_DOOR_SECRET>`) can assert identity; direct requests get 403 (except self-authenticated routes: `/mcp`, `/scim/v2`, `/_ops`, webhooks, OAuth token endpoints, `/_health`, `/_tls/ask`). Compose binds to `127.0.0.1` by default unless `OPENBELT_BIND` is set.

On `bun run dev`, the owner door on `127.0.0.1:<port>` signs you in automatically for `*.localhost` hosts only (bare `localhost`, `127.0.0.1`, and unknown hostnames return 421). The platform port (`<port> + 1000`) has no owner door and accepts only OpenBelt's configured hostnames (`localhost`, `OPENBELT_HOST`, `OPENBELT_BASE_HOST`, loopback, `ts.net`).

`/_me` (`/_me?env=<env>` in previews) returns `{ email, name }` or `null`. Sessions use a single host-scoped `__Host-openbelt_session` cookie signed with `OPENBELT_SESSION_SECRET` (defaults to the admin token).

## Email sign-in

Under `OPENBELT_SIGNIN=email`, users sign in once on the base host with a 6-digit email code (or configured OIDC provider). Each workspace verifies membership and issues its own host-only session.

### Sign-in flow and workspace switching

- Opening a workspace or app link returns directly to that destination after sign-in without a picker.
- Your theme choice syncs across workspaces and devices (first signed-in visit imports any existing local browser theme).
- In the workspace picker, each workspace is one tap (current marked with a check, invites marked **Join**, colleague workspaces **Ask**; **Create a workspace** reveals name + Create). Opening an existing workspace uses its active session or carries your base-host sign-in via a short-lived nonce-bound ticket (`/_signin/return`) with no second code.
- The marketing page's Sign in opens your last-used accessible workspace (or only workspace), falling back to the picker when ambiguous; signed-in visitors see **Dashboard** (`/start`) in the header.
- Clicking the workspace name in the sidebar (**Switch workspace**) opens the picker directly on the base host without redirecting through the current workspace.
- Unknown workspaces return 404 without creating files (operator routes `/_ops/*`, `/_health`, `/_tls/ask` still answer). Signed-out data calls return 401.

### Codes, delivery, and allowlists

- Codes expire after 10 minutes or 5 wrong guesses (single-use; 30s resend cooldown, 10/hour per email, 30/hour per client IP across hosts -> 429). Gmail/Outlook and Google Workspace/Microsoft 365 domains (300 ms MX lookup) show an **Open Gmail** or **Open Outlook** button.
- Production email uses Cloudflare Email Sending via `OPENBELT_MAIL_TOKEN` (Email Sending: Edit), `OPENBELT_MAIL_ACCOUNT`, and `OPENBELT_MAIL_FROM` (default `hello@<base host>`). Codes are never logged in prod; without a mail token (local dev or Docker without mail configured), codes print to the server logs (`docker compose logs openbelt`).
- `OPENBELT_SIGNIN_ALLOW` restricts who receives codes (comma/space-separated emails and `@domains`; disallowed addresses see the normal screen with no email sent).
- Operator bootstrap links: `POST /_ops/signin-links` (`{"email": "..."}`) mints a 15-minute single-use sign-in link; `POST /_ops/claims` mints a 1-hour (`OPENBELT_CLAIM_TTL_SECONDS`) first-admin claim link (`<workspace host>/claim/<code>`, 409 once an admin exists).
- For Tailscale previews of email sign-in, `bun run dev --email` uses email auth on HTTPS and accepts `000000` on `/signin/code` as the latest logged code for that email.

### Google and company OIDC

- **Google:** set `OPENBELT_GOOGLE_CLIENT_ID` and `OPENBELT_GOOGLE_CLIENT_SECRET` (redirect URI `https://<base host>/_signin/google/callback`) to enable **Continue with Google** (`OPENBELT_GOOGLE_ISSUER` overrides for testing).
- **Company SSO:** set `OPENBELT_SSO_ISSUER`, `OPENBELT_SSO_CLIENT_ID`, `OPENBELT_SSO_CLIENT_SECRET`, and optional `OPENBELT_SSO_NAME` (redirect URI `https://<base host>/_signin/sso/callback`).
- Requires a verified email claim (`email_verified`, or Entra ID's `xms_edov` added under Token configuration) and honors `OPENBELT_SIGNIN_ALLOW`. Uses OIDC + PKCE + nonce (10-minute single-use in the initiating browser). Mismatched form/provider emails prompt before signing in.

### Sessions and diagnostics

- Sessions last 30 days (`Secure` cookie: requires HTTPS or `*.localhost`). Signing out ends the base browser sign-in and all derived workspace/app sessions (closing open sockets) without affecting other browsers or MCP tokens. Removing a workspace member ends their sessions there immediately.
- The base host remembers the last email (`__Host-openbelt_email`, 1 year, `HttpOnly`) to prefill **Welcome back** (`/signin?another=1` clears it).
- Signed-out visits to `/signin` log `sign-in: signed-out visitor at /signin: <reason>; remembered email: yes|no` (`no session cookie`, `bad signature`, `cookie expired`, `cookie for another host`, `malformed cookie`, `session ended`). Filter server logs for `"signed-out visitor"` when diagnosing sign-in issues.

## Sign-in on a public host

To put a company identity provider in front of every page of a self-hosted OpenBelt, run OpenBelt with `OPENBELT_SIGNIN=tailscale` behind an identity-aware proxy (for example oauth2-proxy with Caddy). The proxy must:

- Send `X-OpenBelt-Front-Door: <OPENBELT_FRONT_DOOR_SECRET>` (`openssl rand -hex 32`, set on OpenBelt too) on every request it forwards.
- Remove `Tailscale-User-Login` and `Tailscale-User-Name` from incoming requests, then set them to the signed-in person's email and name.
- Cover every workspace and app host with one sign-in (a cookie for `.<OPENBELT_HOST>`), and keep OpenBelt's own port unpublished.
- Pass `/mcp`, `/scim/v2`, webhooks (`/_hook/*`) and the OAuth endpoints (`/_oauth/token`, `/_oauth/register`, `/_oauth/revoke`, `/.well-known/oauth-*`) through without its sign-in: they carry their own credentials.
- Give `check_app` a second HTTPS listener that signs nobody in and only OpenBelt reaches, and set `OPENBELT_CHECK_DOOR=<host>:<port>` to it: `check_app`'s browser cannot sign in at the provider, and uses its own session cookies there.

Workspace joining still governs membership (`"open"`, `"invite"`, or SCIM; [People and groups](./people.md)). For multiple customer IdPs, place a broker (Keycloak or Dex) in front. Removing a user in OpenBelt revokes access immediately (provider cookie refresh takes up to 7 days by default).

For sign-in with a company provider and no extra proxy, use `OPENBELT_SIGNIN=email` with `OPENBELT_SSO_*` ([Google and company OIDC](#google-and-company-oidc)).

## Every app on its own host

Each app runs on its own origin (`<app>--<workspace>.<domain>`) so browsers isolate apps just like separate domains:

- **Origin enforcement:** OpenBelt identifies the calling app by host and rejects cross-origin data calls (`403 cross_origin` via `Origin`/`Sec-Fetch-Site`).
- **Framing protection:** app responses send `Content-Security-Policy: frame-ancestors 'self' https://<workspace>.<domain>` (plus any admin-configured embedder via `workspace_embed_set`), preventing clickjacking. Apps cannot override response headers (`frame-ancestors` in `<meta>` is ignored by browsers).
- **Device permission isolation:** the workspace frame withholds direct camera, mic, and geolocation grants so one app cannot inherit another's grants. Apps use `device` from `/sdk.js` ([SDK](./sdk.md#device)), which prompts per app inside the frame and falls back to browser APIs in standalone windows/tabs.
- **Session scoping:** under Tailscale, the front door authenticates every host directly. In `check_app`, each app host gets its own `__Host-` cookie. Under email sign-in, each app host exchanges a short-lived nonce-bound ticket for its own `__Host-` cookie. Under `*.localhost` every name is cross-site to every other for a browser, so an app's host in the workspace's frame sets that cookie `SameSite=None; Partitioned` (kept apart for the workspace's page, never sent from a page anywhere else); on a real domain the workspace and its apps are same-site and the cookie stays `SameSite=Lax`.

## Installed workspace

### Installing the workspace

- Open the person menu -> **Add to Home Screen** (mobile) or **Install OpenBelt** (desktop). Chromium triggers a native prompt; iPhone shows an interactive 4-step Safari guide.
- Installs are per workspace (origin-isolated, named **OpenBelt**). Standalone windows hide install prompts, keep the workspace switcher, and show **Refresh app** in the person menu and `/settings` to apply OpenBelt platform updates on demand (checking on launch, foreground, reconnect, and every 5 minutes; restores URL and scroll; requires connectivity, no offline cache).

### Installing individual apps (browser & OpenBelt Desktop)

- Open any app's side panel -> **Devices** to install to **This browser** / **This phone** or any connected **OpenBelt Desktop** computer (or manage all devices at `/settings/devices`).
- Each app has its own origin, manifest (`/_pwa/manifest.webmanifest`), desktop metadata (`/_pwa/desktop.json`), generated PNG icons (`/_pwa/icon-{180,192,512}.png`), standalone entry (`/_app`), and install page (`/_install`). An app that ships its own `manifest.webmanifest` installs with its name, icons and start page ([Apps](./apps.md#installable-apps-and-notifications)). Private apps refuse these routes to unauthorized users.
- **OpenBelt Desktop:** clicking **Connect this Mac** in **Settings › Devices** (or **Install** when running locally) exchanges a one-time ticket (`POST /_desktop/connect` -> `http://127.0.0.1:47821/connect` -> `POST /_desktop/redeem`). Download the macOS app from `/_desktop/download` (`OPENBELT_DESKTOP_DOWNLOAD_BASE`, default `https://downloads.openbelt.com`).
- OpenBelt Desktop runs installed apps in one shared host process with lightweight native launchers (`~/Applications/OpenBelt Apps/*.app` on macOS, `.desktop` on Linux), prompts with a native permission sheet pinned to `x-openbelt-version`, and lets you revoke capabilities from the tray menu. First launch plays a brief intro (**Get started** registers login item and opens the workspace; **Esc** dismisses; replay with `--intro`). On macOS it updates itself: it checks `desktop/releases-mac-<arch>.json` under the download base at launch and every 4 hours, downloads a newer signed build in the background, and installs it on the next quit, or right away from the tray's **Restart to update**.

## Notifications

Notifications sent by server functions (`ctx.notify`, [Functions](./functions.md)) are opted into per app:

1. After an app first notifies you, your next visit prompts **Get notifications from this app?** (**Allow** or **Not now**).
2. **Allow** subscribes the device and enables that app; **Not now** stays off without re-prompting.
3. Toggle anytime via **Notifications** in the app's side panel.

- Tapping a notification opens `/a/<app>/<path>` in the workspace frame.
- Choices sync across all your subscribed devices (up to 10 devices per person per workspace; oldest drops past 10; removing a member clears devices). Works in desktop Chrome, Edge, Firefox, Safari, and Android tabs; on iOS/iPadOS 16.4+, install the workspace to the Home Screen first.
- `/_pwa/sw.js` registers only when you allow notifications and handles push/click events without intercepting page requests.
