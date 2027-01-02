# Publish Approval Gate — Twilio Voice Call

LinkedIn posts only after you approve today's article by voice on a Twilio phone
call. **No approval = no post.**

Instagram is **completely independent** of this gate (3 automatic posts/day, no
approval call) — see `AUTOMATION_SETUP.md`.

```
EXTERNAL SCHEDULER (cron-job.org — exact IST timing)
   │  daily 07:00 IST (01:30 UTC)
   ▼
POST /api/cron/generate-article   (CRON_SECRET protected)
   → skips if today (IST) is NOT a LinkedIn day (every 4 days, 2027-01-01 anchor)
   → skips if today's article already exists in data/articles.json
   → GitHub repository_dispatch: event `generate-article`
   → daily-article.yml → scripts/generate-daily-blog.js → commits article

   │  11:30 / 13:30 / 15:30 IST (06:00 / 08:00 / 10:00 UTC)
   ▼
POST /api/cron/publish-call       (CRON_SECRET protected)
   → eligibility: today's article exists AND LinkedIn not posted yet
   → Supabase publish_approvals row for today (attempts, call_sids)
   → Twilio REST: place call to APPROVER_PHONE_NUMBER

   │  17:30 IST (12:00 UTC)  → expiry sweep only (no call)
   ▼
Twilio answers the call → POST /api/twilio/voice?date=YYYY-MM-DD (TwiML)
   → X-Twilio-Signature verified
   → <Say> greeting + <Gather input="speech"> (speech only — keypress ignored)

You speak → Twilio → POST /api/twilio/collect?date=...&round=1|2
   → X-Twilio-Signature verified
   → exact spoken phrase "publish article now"  → status=approved
        → GitHub repository_dispatch: event `publish-approved`
        → payload: { date, approval_id, test }
   → "cancel" / "reject"                       → status=rejected (no more retries today)
   → anything else / silence                   → reprompt once, then this attempt fails

publish-approved.yml (on: repository_dispatch [publish-approved])
   → scripts/verify-approval.js: Supabase row must be status=approved for TODAY's IST date
   → LinkedIn post: unique AI illustration (provider chain) + branded canvas card
   → verify LinkedIn log → commit data/linkedin-posts.json + data/linkedin-images/<date>.jpg
```

> **Timing note:** GitHub Actions `schedule:` has been observed firing 5–8 hours
> late, so the primary trigger for every timed job is the external scheduler
> (cron-job.org) calling the Vercel routes. The GitHub cron lines in
> `daily-article.yml` and `approval-call.yml` remain as a **backup only**.

---

## 1. Supabase SQL (run once in SQL Editor)

```sql
-- Publish approval gate (Twilio voice call)
-- Run this in your Supabase SQL Editor (safe to re-run / idempotent).

CREATE TABLE IF NOT EXISTS publish_approvals (
  id              BIGSERIAL PRIMARY KEY,
  date            DATE NOT NULL UNIQUE,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','calling','approved','rejected','expired')),
  attempts        INT NOT NULL DEFAULT 0,
  call_sids       JSONB NOT NULL DEFAULT '[]'::jsonb,
  approved_at     TIMESTAMPTZ,
  matched_phrase  TEXT,
  last_call_at    TIMESTAMPTZ,
  last_error      TEXT,
  dispatched_at   TIMESTAMPTZ,
  is_test         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Migrations for earlier installs (safe to re-run)
ALTER TABLE publish_approvals ADD COLUMN IF NOT EXISTS call_sids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE publish_approvals ADD COLUMN IF NOT EXISTS last_call_at TIMESTAMPTZ;
ALTER TABLE publish_approvals ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE publish_approvals ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE publish_approvals ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE publish_approvals ADD COLUMN IF NOT EXISTS matched_phrase TEXT;
ALTER TABLE publish_approvals ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_publish_approvals_date ON publish_approvals(date DESC);

-- RLS on, NO public policies: only the service role (server-side) can read/write.
ALTER TABLE publish_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE publish_approvals FROM anon, authenticated;
```

---

## 2. Environment variables

### Vercel (Production + Preview) — server-side only, never `NEXT_PUBLIC_`

| Variable | Purpose |
|---|---|
| `TWILIO_ACCOUNT_SID` | Twilio Account SID (`AC...`) |
| `TWILIO_AUTH_TOKEN` | Twilio Primary Auth Token (also validates webhook signatures) |
| `TWILIO_FROM_NUMBER` | Twilio trial/voice number in E.164 (e.g. `+1737...`) |
| `APPROVER_PHONE_NUMBER` | Your verified mobile in E.164 (e.g. `+9195...`) |
| `APPROVAL_PHRASE` | Exact spoken approval phrase (default `publish article now`) |
| `CRON_SECRET` | Random 32+ char secret; must equal the scheduler / GitHub Actions secret |
| `GITHUB_DISPATCH_TOKEN` | GitHub fine-grained PAT — repo `gnanamuthugm/ai-article-publisher`, **Contents: Read and write** |
| `GITHUB_REPO` | `gnanamuthugm/ai-article-publisher` |
| `APP_BASE_URL` | Optional. Forces the public origin used in TwiML URLs (defaults to request host) |
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Already configured (approval store) |

The Vercel cron routes `/api/cron/generate-article` and `/api/cron/instagram-slot`
reuse `CRON_SECRET`, `GITHUB_DISPATCH_TOKEN` and `GITHUB_REPO` (no extra Vercel
variables needed).

### GitHub Actions secrets

| Secret | Where used |
|---|---|
| `CRON_SECRET` | `approval-call.yml` → calls `/api/cron/publish-call` (must match Vercel) |
| `GEMINI_API_KEY` | `daily-article.yml`, `publish-approved.yml`, `instagram-plan.yml` |
| `UNSPLASH_ACCESS_KEY` | `daily-article.yml` |
| `IMGBB_API_KEY` | `daily-article.yml` (AI cover fallback), `instagram-daily.yml` (image host) |
| `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, `BLOG_BASE_URL` | `publish-approved.yml` |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | workflows that log to Supabase |
| `GEMINI_IMAGE_API_KEY`, `GEMINI_IMAGE_MODEL` | AI image provider chain (Nano Banana) |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_IMAGE_MODEL` | AI image provider chain (Workers AI FLUX) |
| `POLLINATIONS_API_KEY` | AI image provider chain (Pollinations) |
| `OPENROUTER_API_KEY`, `OPENROUTER_IMAGE_MODEL` | AI image provider chain (OpenRouter) |
| `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_USER_ID` | fallback only — preferred is the Supabase `instagram_tokens` row |

---

## 3. Schedule & retry rules

### Schedule (all IST)

| Job | IST | UTC | External scheduler target |
|---|---|---|---|
| Article generation (LinkedIn days only) | 07:00 | 01:30 | `POST /api/cron/generate-article` |
| Approval call attempt 1 | 11:30 | 06:00 | `POST /api/cron/publish-call` |
| Approval call attempt 2 | 13:30 | 08:00 | `POST /api/cron/publish-call` |
| Approval call attempt 3 | 15:30 | 10:00 | `POST /api/cron/publish-call` |
| Approval expiry sweep (no call) | 17:30 | 12:00 | `POST /api/cron/publish-call` |

- **Every 4 days** anchor: 2027-01-01 IST is a LinkedIn day, then every 4 days
  (Jan 1, 5, 9, ... Jan 29, **Feb 2**, 6, ... — no month-boundary gap). The
  shared helper `lib/publish-schedule.js` is used by the cron routes and the
  Node scripts, so the generator, approval gate and poster always agree.
- The article is generated at 07:00 IST, before the first call at 11:30 IST.
- GitHub Actions cron is only the backup (it can be 5–8 hours late); the
  external scheduler (cron-job.org) hits the Vercel routes at the exact times
  and the routes trigger the workflows immediately via `repository_dispatch`.
- Calls are placed **only** when `data/articles.json` has an article dated today (IST)
  and `data/linkedin-posts.json` has no entry for today.
- Max **3 call attempts** per day. `attempts >= 3` → `expired`.
- Saying **"cancel"** (or "reject") sets `rejected` and stops all further calls for the day.
- No answer / wrong phrase twice in one call → that attempt ends; the next scheduled
  call slot retries.
- An **8-minute cooldown** (`CALL_COOLDOWN_MS`) prevents duplicate calls when the
  external scheduler and the GitHub backup fire for the same slot.
- A Twilio REST failure (call not placed) does not consume an attempt; `last_error` is stored.
- If the `repository_dispatch` fails after approval, the row stays `approved` with
  `dispatched_at = null`, and the next cron run (or any call to the cron endpoint) retries it.

### Spoken approval rules (phrase only)

- Speech input only (`<Gather input="speech">`); keypress/DTMF is never accepted.
- Approval phrase: `APPROVAL_PHRASE` (default `publish article now`), with natural variants.
  Case, punctuation and spacing are ignored, and these are **accepted**:
  - `publish article now`
  - `publish the article now` / `publish the article` / `publish article`
  - `publish article now please` / `please publish article now`
  - `yes publish article now` / `okay go ahead and publish the article now`
  - `can you publish the article now please`
- **Negation guard:** any explicit negative/cancel word (`don't`, `do not`,
  `not`, `never`, `no`, `cannot`, `stop`, `cancel`, `reject`, `abort`, `wait`,
  `hold on`) makes the utterance **rejected** — "Please don't publish article now"
  can never approve.
- **Rejected** is also set by `cancel`, `cancel it`, `reject`, `reject it`
  (polite forms like `please cancel` too) and stops all further calls for the day.
- One reprompt per call if the speech is not recognized.

### LinkedIn image (unique, never repeats)

- `scripts/post-to-linkedin.js` builds a **branded 1200×627 card** every time:
  AI illustration background (`scripts/lib/image-provider.js` provider chain:
  Gemini `gemini-2.5-flash-image` → Cloudflare `@cf/black-forest-labs/flux-1-schnell`
  → Pollinations `flux` → OpenRouter image model → canvas-only) + crisp
  node-canvas text overlay (title, summary, category, URL).
- The card is saved to `data/linkedin-images/<date>.jpg` (committed by
  `publish-approved.yml`) and uploaded to LinkedIn as `image/jpeg`.
- The teaser text uses the working GA model `gemini-2.5-flash-lite`
  (override with `LINKEDIN_GEMINI_MODEL`); the old
  `gemini-2.5-flash-preview-04-17` was retired and silently fell back to the
  template teaser.
- The article's blog cover still uses Unsplash, but dedupe is now by stable
  photo id (`photo-...`), never repeating a photo; if no unused photo exists the
  generator creates an AI cover (uploaded to imgbb, allowed in `next.config.ts`).

---

## 4. Files

| File | Purpose |
|---|---|
| `lib/publish-schedule.js` | Shared IST date + every-4-days LinkedIn schedule (CJS, used by Next.js and scripts) |
| `lib/approvals.ts` | Supabase approval store, phrase classification, eligibility, GitHub dispatch |
| `lib/twilio.ts` | Twilio REST call placement, webhook signature validation, TwiML helpers |
| `lib/cron-auth.ts` | `CRON_SECRET` auth + JSON helpers for the cron routes |
| `lib/approvals.ts` → `dispatchRepositoryEvent` | Generic `repository_dispatch` helper |
| `app/api/cron/generate-article/route.ts` | External cron → dispatch `generate-article` on LinkedIn days |
| `app/api/cron/publish-call/route.ts` | Cron endpoint (CRON_SECRET): eligibility + attempt logic + call placement |
| `app/api/twilio/voice/route.ts` | TwiML greeting + speech `<Gather>` |
| `app/api/twilio/collect/route.ts` | Speech result → approve/reject/reprompt → approve dispatches workflow |
| `app/api/approvals/status/route.ts` | Public-safe status: `/api/approvals/status?date=YYYY-MM-DD` |
| `scripts/verify-approval.js` | Re-checks the Supabase approval row inside `publish-approved.yml` |
| `scripts/generate-daily-blog.js` | Article generator (every 4 days, unique cover, AI fallback) |
| `scripts/post-to-linkedin.js` | LinkedIn poster (teaser + unique AI+branded card) |
| `scripts/lib/image-provider.js` | AI image provider chain (Gemini → Cloudflare → Pollinations → OpenRouter → null) |
| `scripts/lib/linkedin-image.js` | 1200×627 branded LinkedIn card renderer |
| `.github/workflows/approval-call.yml` | 06/08/10/12 UTC backup trigger + manual test mode |
| `.github/workflows/publish-approved.yml` | `repository_dispatch` → verify → LinkedIn post → commit |
| `.github/workflows/daily-article.yml` | `generate-article` dispatch + backup 07:30 IST → article generation only |

---

## 5. Deploy & verify

1. Push to `main` → Vercel production deploy + GitHub picks up the new workflows.
2. Run the SQL above in Supabase (and `INSTAGRAM_SUPABASE_SQL.md` for Instagram).
3. Set up the external scheduler (cron-job.org) — see `AUTOMATION_SETUP.md`.
4. Check config (public-safe):
   - `GET https://ai-article-publisher.vercel.app/api/approvals/status` → `{ found: false, ... }`
     (proves the table exists; until the SQL is run this returns an error).
   - `GET https://ai-article-publisher.vercel.app/api/cron/publish-call` → `401 {"error":"unauthorized"}`
   - `GET https://ai-article-publisher.vercel.app/api/cron/generate-article` → `401`
   - `GET https://ai-article-publisher.vercel.app/api/cron/instagram-slot?slot=1` → `401`
     (these prove `CRON_SECRET` is configured and the routes are live).
5. **Test call (no publish):** GitHub → Actions → **Publish Approval Call** → Run workflow →
   `test = true`. This places a real call even on a rest day. Answer, say
   **"publish article now"** → the test approval row becomes `approved` (with
   `is_test = true`), `publish-approved` workflow runs, verifies the row and skips
   LinkedIn. Delete the test row afterwards:
   ```sql
   DELETE FROM publish_approvals WHERE date = '<test date>' AND is_test = TRUE;
   ```
6. **Live:** on the next LinkedIn day, 07:00 IST generates the article, the
   11:30 IST cron places call attempt 1 (13:30 / 15:30 retries); say the phrase
   → `publish-approved.yml` posts LinkedIn with the unique branded card.
   Expiry sweep runs at 17:30 IST.

### Manual override (if the call cannot be answered)

In Supabase SQL Editor:

```sql
INSERT INTO publish_approvals (date, status, attempts, approved_at, matched_phrase, dispatched_at)
VALUES ('YYYY-MM-DD', 'approved', 0, NOW(), 'manual override', NULL)
ON CONFLICT (date) DO UPDATE
  SET status = 'approved', approved_at = NOW(), matched_phrase = 'manual override',
      dispatched_at = NULL, is_test = FALSE, updated_at = NOW();
```

Then trigger the publish workflow (using a PAT with Contents read/write):

```bash
curl -X POST "https://api.github.com/repos/gnanamuthugm/ai-article-publisher/dispatches" \
  -H "Authorization: Bearer $GITHUB_DISPATCH_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -d '{"event_type":"publish-approved","client_payload":{"date":"YYYY-MM-DD","approval_id":<row id>,"test":false}}'
```

---

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| `approval-call.yml` fails with `HTTP 401` | Vercel `CRON_SECRET` and GitHub Actions secret `CRON_SECRET` differ. Set the same value in both and redeploy Vercel. |
| `HTTP 500 {"error":"cron_not_configured"}` | `CRON_SECRET` missing in Vercel → add + Redeploy. |
| `HTTP 500 {"error":"twilio_not_configured"}` | One of `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `APPROVER_PHONE_NUMBER` is missing in Vercel → add + Redeploy. |
| `HTTP 502 {"error":"twilio_call_failed", ...}` | Check Vercel logs / Twilio Console → Monitor → Calls. Trial account must call a **verified** caller ID; check Voice → Geo permissions includes India. |
| `action: skipped, reason: no_article_today` | No article dated today (IST) in `data/articles.json` (not a LinkedIn day, or the 07:00 IST generation failed). |
| `action: skipped, reason: already_posted` | `data/linkedin-posts.json` already has today's post. |
| `action: skipped, reason: call_in_progress` | Another trigger (external scheduler + GitHub backup) called within the 8-minute cooldown — safe to ignore. |
| Voice/collect webhooks return `403 Forbidden` | `X-Twilio-Signature` failed: `TWILIO_AUTH_TOKEN` in Vercel must be the same account's Auth Token, and the public URL must match the URL Twilio requested. |
| Approval says "trigger failed, will retry" | `GITHUB_DISPATCH_TOKEN` / `GITHUB_REPO` wrong, token expired, or PAT lacks **Contents: Read and write**. |
| `publish-approved.yml` fails at "Verify approval in Supabase" | Row not `approved`, date mismatch (must be today IST), or wrong `approval_id`/expired row. Check `/api/approvals/status`. |
| Call placed, but no approval row created | Run the SQL in section 1 (table missing → cron returns `approval_store_error`). |
| Approved but nothing posted | Check the `Publish Approved Article` workflow run. On a non-LinkedIn day LinkedIn skips by design. |
| `publish-approved.yml` fails at "Verify LinkedIn post" | LinkedIn script could not post (token/API error). Check the LinkedIn step logs (`imagePath` / `imageBackground` are logged in `data/linkedin-posts.json`). |
| Article generated hours late | GitHub cron fired late and the external scheduler is not configured — see `AUTOMATION_SETUP.md`. |

---

## 7. Security notes

- `TWILIO_AUTH_TOKEN`, `CRON_SECRET`, `GITHUB_DISPATCH_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`
  are server-side only; never prefix with `NEXT_PUBLIC_`, never paste into chat.
- `/api/twilio/voice` and `/api/twilio/collect` verify `X-Twilio-Signature`
  (HMAC-SHA1 over the full URL + POST params, timing-safe compare) and return `403` otherwise.
- All `/api/cron/*` routes require `Authorization: Bearer <CRON_SECRET>` (timing-safe compare).
- `publish_approvals` has RLS enabled with no policies and `REVOKE ALL` from anon/authenticated.
- `publish-approved.yml` never trusts the dispatch payload alone: the Supabase row must be
  `approved` for today's IST date; old approvals cannot be replayed.
- `/api/approvals/status` exposes only status/attempt metadata (no phone numbers, call SIDs or secrets).
- Test approvals (`is_test = true`) never publish for real.
