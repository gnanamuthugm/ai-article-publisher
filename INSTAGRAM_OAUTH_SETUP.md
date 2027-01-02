# Instagram Auto-Publishing — Unified Login Setup & Operations

This project uses **Instagram API with Unified Login** (built on Facebook Login for Business):
OAuth via the Facebook Login for Business dialog with a `config_id`, API calls via `graph.facebook.com`,
and a **Business Integration System User Access Token (SUAT)** that never expires.

> **Why Unified Login?** Newer Meta apps get "API setup with Unified login" (the
> "API setup with Instagram login" tab is not available for newer apps). Unified Login also
> provides a System User token with `Never` expiration, so no token-refresh cron is needed.

---

## 1. How it works

```
Browser: GET /api/auth/instagram
   → sets short-lived CSRF state cookie
   → redirects to facebook.com/dialog/oauth?client_id=<META_APP_ID>&config_id=<CONFIG_ID>&redirect_uri=...&response_type=code&override_default_response_type=true&prompt=login&state=...

Meta → GET /api/auth/instagram/callback?code=...&state=...
   → verifies state cookie
   → GET graph.facebook.com/v27.0/oauth/access_token (client_id, client_secret, code)
       → Business Integration System User Access Token (SUAT, never expires)
   → GET graph.facebook.com/v27.0/me?fields=client_business_id
   → GET graph.facebook.com/v27.0/me/assigned_instagram_accounts?fields=id,username
   → GET graph.facebook.com/v27.0/me/permissions (best-effort)
   → upsert Supabase `instagram_tokens` row (id = 1) using SUPABASE_SERVICE_ROLE_KEY
   → HTML success page (token is NEVER shown or logged)

GitHub Actions (publish-approved.yml): after the Twilio voice approval and a successful LinkedIn post → `node scripts/post-to-instagram.js`
   → reads token + IG professional account ID from Supabase `instagram_tokens` (or env fallback)
   → generates quiz content (Gemini) + 2 JPEG slides (canvas)
   → uploads slides to imgbb → creates carousel containers on graph.facebook.com → polls → publishes
   → writes data/instagram-posts.json + Supabase `instagram_posts`
```

Files:

| File | Purpose |
|---|---|
| `lib/instagram.ts` | Unified Login OAuth URL, code → SUAT exchange, business ID + IG account lookup, Supabase token store |
| `app/api/auth/instagram/route.ts` | Starts OAuth (CSRF state cookie) |
| `app/api/auth/instagram/callback/route.ts` | Handles redirect, stores token, clean HTML result |
| `app/api/auth/instagram/status/route.ts` | Public-safe connection status (no secrets) |
| `scripts/post-to-instagram.js` | Publishing script (graph.facebook.com, JPEG, loud failures) |
| `scripts/generate-instagram-content.js` | Gemini quiz content (`gemini-2.5-flash-lite`) |
| `INSTAGRAM_SUPABASE_SQL.md` | SQL for `instagram_posts` + `instagram_tokens` |
| `PUBLISH_APPROVALS_SETUP.md` | Twilio voice approval gate (publishing only runs after approval) |

---

## 2. Meta App Dashboard (already configured for this project)

1. Use-case app with **Manage messaging & content on Instagram** → **API setup with Unified login**.
2. **Configure your app**:
   - Configuration: *Instagram API (unified login)*, Login variation **General**,
     Access token **System-user access token (SUAT)**, Expiration **Never (system-user token)**,
     Business assets **Instagram account (required)**.
   - Permissions: at minimum **`instagram_basic`** + **`instagram_content_publish`**
     (Meta may require `instagram_manage_messages` to stay enabled for the use case — leaving it is fine).
   - **Redirect URL**: `https://ai-article-publisher.vercel.app/api/auth/instagram/callback`
     (must match `INSTAGRAM_REDIRECT_URI` character-for-character).
   - Copy the generated **Login URL** / **Configuration ID** → `FB_LOGIN_CONFIG_ID`.
3. **Roles**: the Instagram account (`@devexplain.tech`, professional) is added as **Instagram Tester**
   and the invite is accepted (Instagram web → Settings → Website permissions → Apps and websites →
   Tester Invites). Required while the app is in Development mode.
4. **App settings → Basic**: copy **App ID** → `META_APP_ID` and **App Secret** → `META_APP_SECRET`.
   Use the Meta App ID/Secret, **not** an Instagram App ID/Secret.
5. Webhooks: not used — leave Webhook Subscription **Off**. App Review: not needed for your own account.
6. **Facebook Login for Business → Settings** (App Dashboard left menu → Products → Facebook Login for Business → Settings):
   - Under **Client OAuth Settings**: enable **Client OAuth Login** and **Web OAuth Login**.
   - **Valid OAuth Redirect URIs**: add `https://ai-article-publisher.vercel.app/api/auth/instagram/callback` → **Save changes**.
   - Without this, Meta shows "The redirect URI is not white-listed in the app's client OAuth settings".
7. **App settings → Basic**: add `ai-article-publisher.vercel.app` to **App Domains** and fill Privacy Policy URL / Terms of Service URL if empty.

---

## 3. Supabase (one time, then re-run after SQL updates)

1. Dashboard → **SQL Editor** → run everything in `INSTAGRAM_SUPABASE_SQL.md`.
   - Creates `instagram_posts` and `instagram_tokens` (service-role only, RLS with no public policies).
   - If you ran an earlier version of the SQL, re-run it: the `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`
     and `ALTER COLUMN expires_at DROP NOT NULL` statements migrate `instagram_tokens` in place.
2. Dashboard → **Settings → API** → copy the `service_role` secret key → `SUPABASE_SERVICE_ROLE_KEY`.
3. The existing `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_ANON_KEY` are reused.

---

## 4. Environment variables

Server-side only variables must never be prefixed with `NEXT_PUBLIC_` and never committed.
`.env.local` is gitignored; production values go in Vercel; workflow values go in GitHub Secrets.

| Variable | Vercel (Production) | GitHub Secrets | Local `.env.local` | Notes |
|---|---|---|---|---|
| `META_APP_ID` | ✅ | – | ✅ | Meta App ID (App settings → Basic) |
| `META_APP_SECRET` | ✅ | – | ✅ | Server-side only |
| `FB_LOGIN_CONFIG_ID` | ✅ | – | ✅ | Configuration ID from API setup with Unified login |
| `INSTAGRAM_REDIRECT_URI` | ✅ | – | ✅ (prod URL) | Must match Meta Dashboard exactly |
| `INSTAGRAM_API_VERSION` | optional | optional repo **variable** `vars.INSTAGRAM_API_VERSION` | optional | Default `v27.0` |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | ✅ | ✅ | Token store + Instagram log writes |
| `IMGBB_API_KEY` | – | ✅ | ✅ | Public image hosting |
| `INSTAGRAM_USERNAME` | – | optional | optional | Only needed if multiple IG accounts are assigned to the token |
| `INSTAGRAM_ACCESS_TOKEN` / `INSTAGRAM_USER_ID` | – | optional fallback | optional fallback | Only used if Supabase token store has no row |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | ✅ | ✅ | ✅ | Already configured |
| `GEMINI_API_KEY`, `UNSPLASH_ACCESS_KEY` | existing | ✅ | existing | Already configured |

GitHub repo settings:
- **Secrets and variables → Actions → Secrets**: `SUPABASE_SERVICE_ROLE_KEY`, `IMGBB_API_KEY`
  (and optionally `INSTAGRAM_ACCESS_TOKEN` + `INSTAGRAM_USER_ID` fallback).
- Optional **Variables**: `INSTAGRAM_API_VERSION=v27.0`.

No Vercel cron is needed — the SUAT never expires.

---

## 5. Deploy & connect

1. Deploy the updated code to Vercel (must be done with the owner's permission).
2. Confirm the Redirect URL in Meta matches `INSTAGRAM_REDIRECT_URI`.
3. Open in a browser:
   `https://ai-article-publisher.vercel.app/api/auth/instagram`
4. Log in with Instagram or Facebook, select your business portfolio and `@devexplain.tech`,
   and approve the permissions.
5. You should land on "Instagram connected" showing `@username`, IG professional account ID,
   business portfolio ID, granted permissions and "Never (System User access token)".
6. Check the public-safe status:
   `https://ai-article-publisher.vercel.app/api/auth/instagram/status`
   Expect `"connected": true`, `"igUserId"`, `"username"`, `"neverExpires": true`,
   `"permissions": [...]` containing `instagram_content_publish`. The access token is never returned.

---

## 6. Publishing flow test

Instagram is **fully automatic and independent** of LinkedIn / the Twilio approval
call. It publishes 3 posts per day from `data/instagram-plan.json`:
slot 1 Carousel, slot 2 Single Image, slot 3 Quiz card (see `AUTOMATION_SETUP.md`).

1. **Instagram Plan** (`data/instagram-plan.json`) holds 90 days × 3 slots
   (270 posts) imported from `data/devExplain_90_Day_Instagram_Content.csv`.
   `instagram-plan.yml` auto-generates the next 90 days with Gemini when ≤ 7 days
   remain.
2. **External scheduler (cron-job.org)** calls
   `POST /api/cron/instagram-slot?slot=1|2|3` at the IST posting times.
   The route checks the plan + log and dispatches `instagram-slot`.
3. **Instagram Daily Posts (3 slots)** (`instagram-daily.yml`) runs
   `scripts/post-instagram-slot.js --slot N`:
   - AI background (provider chain, text-free) + node-canvas 1080×1350 card
   - imgbb upload → Instagram Graph API publish
   - logs `data/instagram-posts.json` + Supabase `instagram_posts`
4. Success criteria:
   - Workflow step "Post Instagram slot" is green.
   - `data/instagram-posts.json` has today's entry with `planPostId`, `slot`, `postId`, `imageUrls`.
   - Supabase `instagram_posts` has today's `(date, slot)` row (quiz answer stored there
     and **never** in the public caption).
   - The post is visible on the Instagram profile.
   - Images are **not** committed to git (hosted on imgbb; repo stays small).
5. Failures fail the workflow (no `continue-on-error`) and log a clear message.

### Local dry checks (no posting)

```bash
node scripts/post-instagram-slot.js --slot 1 --date 2027-01-03 --dry-run   # renders previews
node scripts/test-image-providers.js --chain                                # checks AI providers
node --check scripts/post-instagram-slot.js
npx tsc --noEmit
```

---

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| Start route returns `not_configured` | Add `META_APP_ID`, `META_APP_SECRET`, `FB_LOGIN_CONFIG_ID` in Vercel and redeploy. |
| Callback page "Invalid OAuth state" | Cookies blocked or you opened the callback URL directly. Start from `/api/auth/instagram` in the same browser within 10 minutes. |
| Meta error "Invalid redirect_uri" / URI mismatch | `INSTAGRAM_REDIRECT_URI` must exactly equal the Redirect URL saved in the configuration (`https://.../api/auth/instagram/callback`, no trailing slash). |
| Meta error "URL blocked ... redirect URI is not white-listed" | **Resolved for this app.** Root cause was the Unified Login configuration's **Redirect URL** being saved as `.../api/instagram/callback` (missing `/auth`) while the app callback route is `.../api/auth/instagram/callback`. Fix: **Use cases → Customize → API setup with Unified login → Configure your app → register the exact URL `https://<domain>/api/auth/instagram/callback`** (and select it in the dropdown), and keep **Facebook Login for Business → Settings → Valid OAuth Redirect URIs** identical. The dashboard-generated Login URL must contain `redirect_uri=...%2Fapi%2Fauth%2Finstagram%2Fcallback`. |
| Meta error "Invalid scopes" / configuration error | Check `FB_LOGIN_CONFIG_ID` is the selected configuration from API setup with Unified login. |
| Callback "Token store is not configured" | Add `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` in Vercel and redeploy; run the SQL. |
| Callback "Failed to store Instagram token ... column ... does not exist" | Re-run `INSTAGRAM_SUPABASE_SQL.md` (it includes the `ALTER TABLE` migrations). |
| Callback "No Instagram professional account is assigned to this token" | In the login dialog, select the business portfolio + Instagram account (`@devexplain.tech`). Make sure the account is a Professional (Business/Creator) account and accepted the Instagram Tester invite. |
| Workflow fails "Instagram credentials not configured" | Not connected yet or secrets missing: connect via `/api/auth/instagram`; ensure GitHub Secrets include `SUPABASE_SERVICE_ROLE_KEY`. |
| Workflow fails "Could not read instagram_tokens (HTTP …)" | Check Supabase URL/service key in GitHub Secrets and that the tables exist. |
| `(#10) Application does not have permission` / 403 | Check configuration permissions include `instagram_basic` + `instagram_content_publish`, the tester invite is accepted, and the token was generated after the permission change (reconnect). |
| Token stops working | Reconnect at `/api/auth/instagram`. A SUAT stops working if the app is removed from the business portfolio or the Instagram account moves to another business portfolio. |
| `media_publish` rate limit | Max 100 API-published posts / 24h per account; carousel counts as one. |
| `action: skipped, reason: no_plan_posts_today` | The plan `data/instagram-plan.json` has no row for that date (plan ended and the auto-generator has not extended yet — check the **Instagram Plan Generator** workflow). |
| `action: skipped, reason: already_posted` | That `(date, slot)` is already in `data/instagram-posts.json` — nothing to do. |
| Instagram images in git | Should never happen — `data/instagram-images/` is gitignored; only imgbb URLs are logged. |

---

## 8. Security notes

- `META_APP_SECRET`, `SUPABASE_SERVICE_ROLE_KEY` and access tokens are server-side only.
  They are read from `process.env`, never rendered in HTML, never logged, and not returned by
  `/api/auth/instagram/status`.
- `instagram_tokens` has RLS enabled with no public policies and `REVOKE ALL` from anon/authenticated.
- OAuth has CSRF protection via a random `state` stored in an httpOnly, SameSite=Lax cookie
  (10-minute lifetime, cleared after callback).
- Never commit `.env.local` or paste secrets into issues/chat. Rotate any key that has been exposed.
