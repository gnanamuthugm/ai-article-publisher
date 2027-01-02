import { NextRequest, NextResponse } from 'next/server';
import {
  dispatchRepositoryEvent,
  fetchRepoJson,
  getISTDate,
  isLinkedInDayIST,
} from '@/lib/approvals';
import { cronJson, errorMessage, getCronSecret, isCronAuthorized } from '@/lib/cron-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET/POST /api/cron/generate-article?date=YYYY-MM-DD (optional)
 *
 * Protected by CRON_SECRET. Meant to be called by an external scheduler
 * (e.g. cron-job.org) every day at ~07:00 IST:
 *   - skips when today (IST) is not a LinkedIn publish day (every 4 days)
 *   - skips when today's article already exists in data/articles.json
 *   - otherwise sends a GitHub `repository_dispatch` event `generate-article`,
 *     which runs .github/workflows/daily-article.yml right away.
 */
async function handle(request: NextRequest): Promise<NextResponse> {
  const secret = getCronSecret();
  if (!secret) return cronJson({ ok: false, error: 'cron_not_configured' }, 500);
  if (!isCronAuthorized(request, secret)) {
    return cronJson({ ok: false, error: 'unauthorized' }, 401);
  }

  const date = request.nextUrl.searchParams.get('date') || getISTDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return cronJson({ ok: false, error: 'invalid_date', hint: 'Use YYYY-MM-DD' }, 400);
  }

  if (!isLinkedInDayIST(date)) {
    return cronJson({ ok: true, date, action: 'skipped', reason: 'not_linkedin_day' });
  }

  try {
    const articles = await fetchRepoJson<Array<{ date?: string }>>('data/articles.json');
    if (Array.isArray(articles) && articles.some((a) => a && a.date === date)) {
      return cronJson({ ok: true, date, action: 'skipped', reason: 'article_exists' });
    }
  } catch (error) {
    return cronJson(
      { ok: false, date, error: 'repo_read_failed', detail: errorMessage(error) },
      502
    );
  }

  try {
    await dispatchRepositoryEvent('generate-article', { date });
  } catch (error) {
    return cronJson({ ok: false, date, error: 'dispatch_failed', detail: errorMessage(error) }, 502);
  }

  return cronJson({ ok: true, date, action: 'dispatched', event: 'generate-article' });
}

export async function POST(request: NextRequest) {
  return handle(request);
}

export async function GET(request: NextRequest) {
  return handle(request);
}
