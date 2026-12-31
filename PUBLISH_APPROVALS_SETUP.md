# Publish Approval Gate — Twilio Voice Call

LinkedIn (and then Instagram) posts only after you approve today's article by
voice on a Twilio phone call. **No approval = no post.**

```
approval-call.yml (GitHub Actions cron: 09:30 / 11:30 / 13:30 / 15:30 IST)
   → POST /api/cron/publish-call  (CRON_SECRET protected)
       → eligibility: today's article exists AND LinkedIn not posted yet
       → Supabase publish_approvals row for today (attempts, call_sids)
       → Twilio REST: place call to APPROVER_PHONE_NUMBER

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
   → LinkedIn post first → verify LinkedIn log → commit
   → Instagram post only after LinkedIn succeeded → commit
```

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
| `CRON_SECRET` | Random 32+ char secret; must equal the GitHub Actions secret |
| `GITHUB_DISPATCH_TOKEN` | GitHub fine-grained PAT — repo `gnanamuthugm/ai-article-publisher`, **Contents: Read and write** |
| `GITHUB_REPO` | `gnanamuthugm/ai-article-publisher` |
| `APP_BASE_URL` | Optional. Forces the public origin used in TwiML URLs (defaults to request host) |
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Already configured (approval store) |

### GitHub Actions secrets

| Secret | Where used |
|---|---|
| `CRON_SECRET` | `approval-call.yml` → calls `/api/cron/publish-call` (must match Vercel) |
| existing secrets (`SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `UNSPLASH_ACCESS_KEY`, `LINKEDIN_*`, `BLOG_BASE_URL`, `IMGBB_API_KEY`) | `publish-approved.yml` |

---

## 3. Schedule & retry rules

| IST time | UTC cron | Action |
|---|---|---|
| 09:30 | `0 4 * * *` | Call attempt 1 |
| 11:30 | `0 6 * * *` | Call attempt 2 (if not approved/rejected yet) |
| 13:30 | `0 8 * * *` | Call attempt 3 |
| 15:30 | `0 10 * * *` | Expiry sweep — marks the day `expired` if still undecided; never calls |

- GitHub Actions cron can start **5–15 minutes late** on the free tier.
- Calls are placed **only** when `data/articles.json` has an article dated today (IST)
  and `data/linkedin-posts.json` has no entry for today.
- Max **3 call attempts** per day. `attempts >= 3` → `expired`.
- Saying **"cancel"** (or "reject") sets `rejected` and stops all further calls for the day.
- No answer / wrong phrase twice in one call → that attempt ends; the next scheduled
  cron slot retries.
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

---

## 4. Files

| File | Purpose |
|---|---|
| `lib/approvals.ts` | Supabase approval store, phrase classification, eligibility, GitHub dispatch |
| `lib/twilio.ts` | Twilio REST call placement, webhook signature validation, TwiML helpers |
| `app/api/cron/publish-call/route.ts` | Cron endpoint (CRON_SECRET): eligibility + attempt logic + call placement |
| `app/api/twilio/voice/route.ts` | TwiML greeting + speech `<Gather>` |
| `app/api/twilio/collect/route.ts` | Speech result → approve/reject/reprompt → approve dispatches workflow |
| `app/api/approvals/status/route.ts` | Public-safe status: `/api/approvals/status?date=YYYY-MM-DD` |
| `scripts/verify-approval.js` | Re-checks the Supabase approval row inside `publish-approved.yml` |
| `.github/workflows/approval-call.yml` | 09:30 / 11:30 / 13:30 / 15:30 IST trigger + manual test mode |
| `.github/workflows/publish-approved.yml` | `repository_dispatch` → verify → LinkedIn → Instagram |
| `.github/workflows/daily-article.yml` | Article generation only (no posting) |

---

## 5. Deploy & verify

1. Push to `main` → Vercel production deploy + GitHub picks up the new workflows.
2. Run the SQL above in Supabase.
3. Check config (public-safe):
   - `GET https://ai-article-publisher.vercel.app/api/approvals/status` → `{ found: false, ... }`
     (proves the table exists; until the SQL is run this returns an error).
   - `GET https://ai-article-publisher.vercel.app/api/cron/publish-call` → `401 {"error":"unauthorized"}`
     (proves `CRON_SECRET` is configured and the route is live).
4. **Test call (no publish):** GitHub → Actions → **Publish Approval Call** → Run workflow →
   `test = true`. This places a real call even on a rest day. Answer, say
   **"publish article now"** → the test approval row becomes `approved` (with
   `is_test = true`), `publish-approved` workflow runs, verifies the row and skips
   LinkedIn/Instagram. Delete the test row afterwards:
   ```sql
   DELETE FROM publish_approvals WHERE date = '<test date>' AND is_test = TRUE;
   ```
5. **Live:** on the next publish day the 09:30 IST cron places the real call; say the
   phrase → `publish-approved.yml` posts LinkedIn first, then Instagram.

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
| `HTTP 502 {"error":"twilio_call_failed", ...}` | Check Vercel logs / Twilio Console → Monitor → Calls. Trial account must call a **verified** caller ID; check Voice → Geo permissions includes India. If the detail says `trial accounts have limited parameter access`, the call request included parameters a trial account disallows — the code sends only `To`/`From`/`Url` for this reason. |
| `action: skipped, reason: no_article_today` | No article dated today (IST) in `data/articles.json` (rest day, or 07:30 IST generation failed). |
| `action: skipped, reason: already_posted` | `data/linkedin-posts.json` already has today's post. |
| Voice/collect webhooks return `403 Forbidden` | `X-Twilio-Signature` failed: `TWILIO_AUTH_TOKEN` in Vercel must be the same account's Auth Token, and the public URL must match the URL Twilio requested (don't open these routes via a different domain). |
| Approval says "trigger failed, will retry" | `GITHUB_DISPATCH_TOKEN` / `GITHUB_REPO` wrong, token expired, or PAT lacks **Contents: Read and write**. Fix Vercel env, then any cron call (or manual re-dispatch) retries the dispatch. |
| `publish-approved.yml` fails at "Verify approval in Supabase" | Row not `approved`, date mismatch (must be today IST), or wrong `approval_id`/expired row. Check `/api/approvals/status`. |
| Call placed, but no approval row created | Run the SQL in section 1 (table missing → cron returns `approval_store_error`). |
| Approved but nothing posted | Check the `Publish Approved Article` workflow run. On a rest day LinkedIn/Instagram scripts skip by design. |
| `publish-approved.yml` fails at "Verify LinkedIn post" | LinkedIn script could not post (token/API error) — Instagram is intentionally skipped. Check the LinkedIn step logs. |

---

## 7. Security notes

- `TWILIO_AUTH_TOKEN`, `CRON_SECRET`, `GITHUB_DISPATCH_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`
  are server-side only; never prefix with `NEXT_PUBLIC_`, never paste into chat.
- `/api/twilio/voice` and `/api/twilio/collect` verify `X-Twilio-Signature`
  (HMAC-SHA1 over the full URL + POST params, timing-safe compare) and return `403` otherwise.
- `/api/cron/publish-call` requires `Authorization: Bearer <CRON_SECRET>` (timing-safe compare).
- `publish_approvals` has RLS enabled with no policies and `REVOKE ALL` from anon/authenticated.
- `publish-approved.yml` never trusts the dispatch payload alone: the Supabase row must be
  `approved` for today's IST date; old approvals cannot be replayed.
- `/api/approvals/status` exposes only status/attempt metadata (no phone numbers, call SIDs or secrets).
- Test approvals (`is_test = true`) never publish for real.
