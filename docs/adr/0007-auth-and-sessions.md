# ADR-0007: Authentication and sessions with Supabase Auth

- **Status:** Accepted (implemented on `main`)
- **Date:** 2026-11-30
- Shaped by skill: engineering:architecture (security lens from engineering:code-review)

## Context

§2 step 1 asks for passwordless sign-in (email magic link or Google). §14 asks for short-lived JWTs
(1 hour) with refresh-token rotation and a sessions list with revoke. The API must verify tokens without
calling Supabase on every request.

## Decision

1. **Identity provider: Supabase Auth.** `/login` (`app/(auth)/login/page.tsx`) offers
   `signInWithOtp` (magic link) and `signInWithOAuth({ provider: "google" })`. Both redirect to
   `/auth/callback?next=<path>`, which calls `exchangeCodeForSession(code)` and then navigates to `next`
   (only same-origin paths starting with a single `/`; default `/today`).
2. **Browser session.** `@supabase/ssr`'s `createBrowserClient` stores the session; the SDK's
   `request()` reads `getSession().access_token` and sends `Authorization: Bearer <jwt>` on every API call.
   supabase-js refreshes the access token automatically using the refresh token.
3. **Token verification in the API** (`core/auth.py::decode_token`):
   - `alg = HS256` → verified with `SUPABASE_JWT_SECRET` (legacy Supabase projects). Rejected if the
     secret is unset.
   - any other `alg` (new projects' asymmetric signing keys) → key fetched from `SUPABASE_JWKS_URL` via
     `PyJWKClient` (cached). Rejected if the URL is unset.
   - `aud` must equal `SUPABASE_JWT_AUDIENCE` (default `authenticated`); `exp` and `sub` are required.
4. **Profile row.** Migration `core_init` creates trigger `on_auth_user_created` on `auth.users` that
   inserts `core.users(id, email, display_name, avatar_url)` from `raw_user_meta_data`
   (`full_name`/`name`, `avatar_url`). `current_actor` also upserts the row on each request as a safety
   net (only if the `auth.users` row exists).
5. **Lifetimes.** `supabase/config.toml` (local) sets `jwt_expiry = 3600`,
   `enable_refresh_token_rotation = true`, `refresh_token_reuse_interval = 10`. Production must be
   configured the same way in the dashboard (RUNBOOK).
6. **Client-side gate.** `app/(app)/layout.tsx` checks the Supabase session; no session → `/login?next=…`;
   `/me` says `needs_onboarding` → `/onboarding`. There is no Next.js middleware or server-side session
   check; protection of data is entirely in the API.
7. **Sign-out.** The top bar calls `supabase.auth.signOut()`, whose default scope in supabase-js v2 is
   `global` (all sessions of the user are revoked).

## Consequences

- No passwords stored or handled by Aayama.
- The API is stateless with respect to sessions; revoking a session takes effect when the current access
  token expires (≤ 1 hour), since the API does not check revocation.
- Switching from HS256 to asymmetric keys needs only `SUPABASE_JWKS_URL`; both can be set during the
  migration window.
- Client-only gating means protected page shells can be fetched without a session (they render nothing
  useful); acceptable because all data requires a valid JWT.
- A per-device sessions list with individual revoke (§14) is not possible client-side with supabase-js;
  `/account` with "sign out everywhere" is _planned_ (the route does not exist yet; DECISIONS n).

## Alternatives considered

| Option | Why not |
|---|---|
| Own auth (passwords, sessions table) | Security burden; spec wants passwordless. |
| Calling Supabase `/auth/v1/user` per request | Adds a network hop and a dependency on Auth availability for every API call. |
| Server-side session cookies + Next.js middleware | More moving parts; the app is client-rendered and the API is the security boundary. |

## Update — simplified sign-in (email + password)

Magic links proved fragile in practice (PKCE verifier cookie must exist in the same browser that requested
the link) and slow for first-time users. Sign-in is now **email + password** (`signUp` / `signInWithPassword`)
on a single screen with a Sign in / Create account toggle; first-time sign-up asks only for name, email and
password, and with "Confirm email" off in Supabase the user lands in onboarding immediately. Google OAuth is
kept as an optional second path. Organisation **invitations are unchanged**: they are matched by email after
sign-in (`GET /me` → `invitations`), so an invitee simply creates an account with the invited address.
