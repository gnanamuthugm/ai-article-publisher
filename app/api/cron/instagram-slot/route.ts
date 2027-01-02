import { NextRequest, NextResponse } from 'next/server';
import { dispatchRepositoryEvent, fetchRepoJson, getISTDate } from '@/lib/approvals';
import { cronJson, errorMessage, getCronSecret, isCronAuthorized } from '@/lib/cron-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface PlanPost {
  postId: string;
  date: string;
  slot: number;
}

interface PlanFile {
  posts?: PlanPost[];
}

interface LogEntry {
  date?: string;
  slot?: number;
  planPostId?: string;
}

/** Resolve the plan post id for a slot (slot 3 can be derived from slot 1 on CSV plans). */
function resolvePlanPostId(todays: PlanPost[], slot: number): string | null {
  const direct = todays.find((p) => Number(p.slot) === slot);
  if (direct) return direct.postId;
  if (slot === 3) {
    const base = todays.find((p) => Number(p.slot) === 1);
    if (base) return `${base.postId.replace(/-\d+$/, '')}-3`;
  }
  return null;
}

function alreadyPosted(log: LogEntry[], date: string, slot: number, planPostId: string): boolean {
  if (!Array.isArray(log)) return false;
  return log.some(
    (e) =>
      !!e &&
      (e.planPostId === planPostId || (e.date === date && Number(e.slot) === slot))
  );
}

/**
 * GET/POST /api/cron/instagram-slot?slot=1|2|3&date=YYYY-MM-DD (optional)
 *
 * Protected by CRON_SECRET. Called by an external scheduler (cron-job.org) at
 * the devExplain posting times (IST):
 *   slot 1 (Carousel)   Mon-Fri 07:30, Sat-Sun 09:00
 *   slot 2 (Single)     Mon-Fri 12:30, Sat-Sun 13:00
 *   slot 3 (Quiz card)  daily 20:00
 *
 * Skips when:
 *   - the plan (data/instagram-plan.json) has no post for that date/slot
 *   - the post is already published (data/instagram-posts.json)
 * Otherwise triggers GitHub `repository_dispatch` event `instagram-slot`,
 * which runs .github/workflows/instagram-daily.yml immediately.
 */
async function handle(request: NextRequest): Promise<NextResponse> {
  const secret = getCronSecret();
  if (!secret) return cronJson({ ok: false, error: 'cron_not_configured' }, 500);
  if (!isCronAuthorized(request, secret)) {
    return cronJson({ ok: false, error: 'unauthorized' }, 401);
  }

  const slot = Number(request.nextUrl.searchParams.get('slot'));
  if (![1, 2, 3].includes(slot)) {
    return cronJson({ ok: false, error: 'invalid_slot', hint: 'Use slot=1, 2 or 3' }, 400);
  }
  const date = request.nextUrl.searchParams.get('date') || getISTDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return cronJson({ ok: false, error: 'invalid_date', hint: 'Use YYYY-MM-DD' }, 400);
  }

  let plan: PlanFile;
  let log: LogEntry[];
  try {
    plan = await fetchRepoJson<PlanFile>('data/instagram-plan.json');
    log = await fetchRepoJson<LogEntry[]>('data/instagram-posts.json');
  } catch (error) {
    return cronJson(
      { ok: false, date, slot, error: 'repo_read_failed', detail: errorMessage(error) },
      502
    );
  }

  const todays = (plan.posts || []).filter((p) => p && p.date === date);
  if (todays.length === 0) {
    return cronJson({ ok: true, date, slot, action: 'skipped', reason: 'no_plan_posts_today' });
  }
  const planPostId = resolvePlanPostId(todays, slot);
  if (!planPostId) {
    return cronJson({ ok: true, date, slot, action: 'skipped', reason: 'no_plan_post_for_slot' });
  }
  if (alreadyPosted(log, date, slot, planPostId)) {
    return cronJson({
      ok: true,
      date,
      slot,
      action: 'skipped',
      reason: 'already_posted',
      planPostId,
    });
  }

  try {
    await dispatchRepositoryEvent('instagram-slot', { slot, date, planPostId });
  } catch (error) {
    return cronJson(
      { ok: false, date, slot, error: 'dispatch_failed', detail: errorMessage(error) },
      502
    );
  }

  return cronJson({
    ok: true,
    date,
    slot,
    action: 'dispatched',
    event: 'instagram-slot',
    planPostId,
  });
}

export async function POST(request: NextRequest) {
  return handle(request);
}

export async function GET(request: NextRequest) {
  return handle(request);
}
