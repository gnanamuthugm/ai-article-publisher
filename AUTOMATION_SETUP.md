# Automation Setup — Exact Timing via External Scheduler

GitHub Actions `schedule:` is unreliable for time-critical jobs (observed running
5–8 hours late). The production design is therefore:

```
cron-job.org (exact IST timing)
   │  POST https://ai-article-publisher.vercel.app/api/cron/...
   │  Authorization: Bearer <CRON_SECRET>
   ▼
Vercel API routes (idempotent; skip when nothing to do)
   │  GitHub repository_dispatch (GITHUB_DISPATCH_TOKEN)
   ▼
GitHub Actions workflows (run within seconds, do the actual work)
```

GitHub cron lines remain in the workflows as a **backup only**.

---

## 1. What runs when (all times IST)

| Job | When (IST) | UTC cron expression | Route / trigger | Workflow |
|---|---|---|---|---|
| LinkedIn article generation | Daily 07:00 | `30 1 * * *` | `POST /api/cron/generate-article` | `daily-article.yml` (`generate-article`) |
| Approval call attempt 1 | Daily 11:30 | `0 6 * * *` | `POST /api/cron/publish-call` | inline curl (no workflow needed) |
| Approval call attempt 2 | Daily 13:30 | `0 8 * * *` | `POST /api/cron/publish-call` | inline curl |
| Approval call attempt 3 | Daily 15:30 | `0 10 * * *` | `POST /api/cron/publish-call` | inline curl |
| Approval expiry sweep | Daily 17:30 | `0 12 * * *` | `POST /api/cron/publish-call` | inline curl |
| Instagram slot 1 — Carousel | Mon–Fri 07:30 | `0 2 * * 1-5` | `POST /api/cron/instagram-slot?slot=1` | `instagram-daily.yml` (`instagram-slot`) |
| Instagram slot 1 — Carousel | Sat–Sun 09:00 | `30 3 * * 0,6` | `POST /api/cron/instagram-slot?slot=1` | `instagram-daily.yml` |
| Instagram slot 2 — Single Image | Mon–Fri 12:30 | `0 7 * * 1-5` | `POST /api/cron/instagram-slot?slot=2` | `instagram-daily.yml` |
| Instagram slot 2 — Single Image | Sat–Sun 13:00 | `30 7 * * 0,6` | `POST /api/cron/instagram-slot?slot=2` | `instagram-daily.yml` |
| Instagram slot 3 — Quiz card | Daily 20:00 | `30 14 * * *` | `POST /api/cron/instagram-slot?slot=3` | `instagram-daily.yml` |
| Instagram plan generation | Daily 09:00 (check) | GitHub `30 3 * * *` (not time-critical) | `instagram-plan.yml` schedule | `instagram-plan.yml` |

Notes:

- **LinkedIn is every 4 days** (anchor 2027-01-01 IST: Jan 1, 5, 9, …, Feb 2, …).
  The daily `generate-article` route and `post-to-linkedin.js` both enforce this,
  so it is safe to call every day — it returns `skipped: not_linkedin_day` on rest days.
- **Approval calls are only placed on LinkedIn days**, only after today's article
  exists and LinkedIn has not posted yet. The 17:30 IST call is an expiry sweep
  (never places a call).
- **Instagram is daily, 3 posts, no approval call.**
- The plan generator is not time-critical: every day at 09:00 IST it checks
  `data/instagram-plan.json`; it only calls Gemini when ≤ 7 days remain, then
  appends the next 90 days and commits. Zero manual work.
- All cron expressions above are **UTC**. If you set timezone IST in cron-job.org,
  use the IST times from the table instead.

---

## 2. Vercel environment variables

Set these in Vercel (Production + Preview) and redeploy:

| Variable | Required for |
|---|---|
| `CRON_SECRET` | Auth on every `/api/cron/*` route + scheduler header |
| `GITHUB_DISPATCH_TOKEN` | Fine-grained PAT for `gnanamuthugm/ai-article-publisher` with **Contents: Read and write** |
| `GITHUB_REPO` | `gnanamuthugm/ai-article-publisher` |
| `TWILIO_*`, `APPROVER_PHONE_NUMBER`, `APPROVAL_PHRASE`, `APP_BASE_URL` | Approval calls (see `PUBLISH_APPROVALS_SETUP.md`) |
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Approval store, Instagram token store + logs |

The GitHub workflows need the secrets listed in `PUBLISH_APPROVALS_SETUP.md` §2
(including the AI image provider keys `GEMINI_IMAGE_API_KEY`,
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `POLLINATIONS_API_KEY`,
`OPENROUTER_API_KEY`, plus optional `GEMINI_IMAGE_MODEL` / `OPENROUTER_IMAGE_MODEL`)
and `IMGBB_API_KEY`.

Optional repository **variables** (Settings → Secrets and variables → Actions → Variables):
`IMAGE_PROVIDER_ORDER` (e.g. `gemini,cloudflare,pollinations,openrouter`),
`LINKEDIN_GEMINI_MODEL`, `INSTAGRAM_PLAN_MODEL`, `INSTAGRAM_API_VERSION`,
`CLOUDFLARE_IMAGE_MODEL`, `POLLINATIONS_IMAGE_MODEL`, `OPENROUTER_IMAGE_MODEL`.

---

## 3. Configure cron-job.org (free, 1-minute precision)

1. Create an account at <https://cron-job.org>.
2. Create one cron job per row of the table in §1 (10 jobs total):
   - **Title:** e.g. `devExplain IG slot 1 (Mon-Fri)`
   - **URL:**
     - `https://ai-article-publisher.vercel.app/api/cron/generate-article`
     - `https://ai-article-publisher.vercel.app/api/cron/publish-call`
     - `https://ai-article-publisher.vercel.app/api/cron/instagram-slot?slot=1`
     - `https://ai-article-publisher.vercel.app/api/cron/instagram-slot?slot=2`
     - `https://ai-article-publisher.vercel.app/api/cron/instagram-slot?slot=3`
   - **Schedule:** choose *Custom* (cron expression) and paste the UTC
     expression from the table (cron-job.org cron uses the job's timezone —
     select **UTC** to match the expressions above).
   - **Request method:** `POST`
   - **Headers:** `Authorization: Bearer <CRON_SECRET>` (do not put the secret
     in the URL).
   - **Notifications:** enable failure notifications so a 5xx/401 emails you.
3. Click **Test run** on each job once. Expected responses:
   - `generate-article`: `200 {"ok":true,"date":"...","action":"skipped","reason":"not_linkedin_day"|"article_exists"}` or `{"action":"dispatched"}`
   - `publish-call`: `200 {"action":"skipped",...}` or `401` if the secret is wrong
   - `instagram-slot?slot=1`: `200 {"action":"skipped","reason":"already_posted"|"no_plan_posts_today"}` or `{"action":"dispatched"}`
4. If you prefer fewer jobs, cron-job.org supports multiple execution times per
   job, but keep **weekday** and **weekend** Instagram slot 1/2 jobs separate
   because their times differ.

### Timezone quick reference

- IST = UTC + 5:30. All cron expressions in §1 are UTC.
- Weekday/weekend is the **IST** day; the UTC expressions above already map correctly
  (morning IST slots fall on the same UTC date).

---

## 4. Verify end-to-end

### Routes live (public-safe)

```bash
curl -i https://ai-article-publisher.vercel.app/api/cron/generate-article
# -> 401 {"ok":false,"error":"unauthorized"}

curl -i -X POST -H "Authorization: Bearer $CRON_SECRET" \
  "https://ai-article-publisher.vercel.app/api/cron/generate-article"
# -> 200 { "ok": true, "action": "skipped" | "dispatched" }
```

### Manual GitHub triggers (dry runs)

Actions → workflow → **Run workflow**:

- **Instagram Daily Posts (3 slots)** — pick `slot`, optional `date`, set
  `dry_run = true` → renders previews only and uploads them as the workflow
  artifact `instagram-preview-<run>-slot<N>` (download from the run page).
  Set `dry_run = false` to publish immediately (idempotent — skips if that
  date/slot is already logged).
- **Instagram Plan Generator (Next 3 Months)** — `dry_run = true` to test
  generation without writing; `force = true` to generate the next 90 days
  immediately.
- **Publish Approval Call** — `test = true` places a real test call (never publishes).
- **CCAIP Blog Publisher (Every 4 Days)** — run anytime; it generates nothing
  on non-LinkedIn days.

### Local commands

```bash
node scripts/import-instagram-plan.js --no-ai          # rebuild plan from CSV
node scripts/post-instagram-slot.js --slot 1 --dry-run # render previews
node scripts/test-image-providers.js                    # which AI providers work
node scripts/test-image-providers.js --chain            # test fallback chain
```

---

## 5. Provider chain (AI images)

`scripts/lib/image-provider.js` tries providers in order, per image, and returns
the first success. On total failure it returns `null` and the renderer falls back
to a canvas-only branded background (posts still publish).

| Order | Provider | Model (default) | Secret(s) |
|---|---|---|---|
| 1 | Gemini (Nano Banana) | `gemini-2.5-flash-image` | `GEMINI_IMAGE_API_KEY` |
| 2 | Cloudflare Workers AI | `@cf/black-forest-labs/flux-1-schnell` | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` |
| 3 | Pollinations | `flux` | `POLLINATIONS_API_KEY` (optional; anonymous throttled to 1 image / 46 s) |
| 4 | OpenRouter | `OPENROUTER_IMAGE_MODEL` (default `google/gemini-2.5-flash-image-preview`) | `OPENROUTER_API_KEY` |
| 5 | Canvas-only | node-canvas gradient + shapes | none |

- Override order with `IMAGE_PROVIDER_ORDER` (repo variable / env), e.g. `gemini,cloudflare`.
- Every prompt is **text-free** (`buildIllustrationPrompt`) — all text is drawn
  by node-canvas on top, so it is always crisp and correctly spelled.
- LinkedIn card: AI background + 1200×627 branded card saved to
  `data/linkedin-images/<date>.jpg` (committed) and uploaded to LinkedIn.
- Instagram: 1080×1350 JPEGs per slide, uploaded to imgbb, **not** committed.
- Article cover: Unsplash photo-id dedupe; if no unused photo exists, AI cover
  uploaded to imgbb (`i.ibb.co` is allowed in `next.config.ts`); last resort is
  a deterministic Pollinations URL (`image.pollinations.ai` also allowed).

---

## 6. Instagram posting calendar (from the plan)

- Plan file: `data/instagram-plan.json` (single file, appended by the generator).
- First 90 days: **2027-01-03 → 2027-04-02**, 90 days × 3 slots = **270 posts**
  (180 from `data/devExplain_90_Day_Instagram_Content.csv` + 90 quiz rows).
- Posting times (IST): weekdays 07:30 / 12:30 / 20:00, weekends 09:00 / 13:00 / 20:00.
- Slot 1 Carousel (5 slides: Cover → Concept → Real-World Example → Key Takeaway → CTA),
  slot 2 Single Image, slot 3 Quiz card.
- **Quiz answers are never in the caption or image** — stored in
  `data/instagram-posts.json` and Supabase `instagram_posts.quiz_correct` /
  `quiz_answer_index` / `quiz_explanation`.
- From **2027-03-26** (7 days before end) the daily `instagram-plan.yml` check
  sees ≤ 7 days left and generates the next 90 days with Gemini, appends to the
  same plan file, validates and commits — automatic, no manual work.

---

## 7. Files

| File | Purpose |
|---|---|
| `lib/publish-schedule.js` | Shared IST date + every-4-days LinkedIn schedule |
| `lib/cron-auth.ts` | `CRON_SECRET` auth helper for cron routes |
| `app/api/cron/generate-article/route.ts` | 07:00 IST → `generate-article` dispatch |
| `app/api/cron/instagram-slot/route.ts` | IG slot times → `instagram-slot` dispatch |
| `app/api/cron/publish-call/route.ts` | Approval call attempts + expiry |
| `.github/workflows/daily-article.yml` | Article generation (dispatch + backup cron) |
| `.github/workflows/approval-call.yml` | Backup approval call triggers |
| `.github/workflows/publish-approved.yml` | LinkedIn publish after spoken approval |
| `.github/workflows/instagram-daily.yml` | One Instagram slot per run (dispatch + manual) |
| `.github/workflows/instagram-plan.yml` | Auto-extend plan 90 days when ≤ 7 days left |
| `scripts/generate-daily-blog.js` | Article generation, unique Unsplash cover / AI fallback |
| `scripts/post-to-linkedin.js` | LinkedIn teaser + unique branded image |
| `scripts/post-instagram-slot.js` | Instagram slot renderer + publisher |
| `scripts/import-instagram-plan.js` | CSV → 270-row plan (quiz rows) |
| `scripts/enrich-instagram-quizzes.js` | Upgrades fallback quiz rows to Gemini quizzes (first CI run; no-op later) |
| `scripts/generate-instagram-plan.js` | Next 90-day plan generator (Gemini) |
| `scripts/test-image-providers.js` | Provider smoke test |
| `scripts/lib/image-provider.js` | AI image provider chain |
| `scripts/lib/instagram-canvas.js` | 1080×1350 carousel/single/quiz renderers |
| `scripts/lib/linkedin-image.js` | 1200×627 LinkedIn card renderer |
| `scripts/lib/instagram-api.js` | Instagram Graph API + Supabase helpers |
| `scripts/lib/imgbb.js` | imgbb upload helper |
| `scripts/lib/canvas-utils.js` | Shared canvas helpers + category themes |
| `data/instagram-plan.json` | Active 90-day Instagram plan (single file) |
| `data/instagram-posts.json` | Instagram publish log (idempotency + quiz answers) |
| `data/linkedin-posts.json` | LinkedIn publish log |
| `data/linkedin-images/<date>.jpg` | Committed LinkedIn branded cards |
