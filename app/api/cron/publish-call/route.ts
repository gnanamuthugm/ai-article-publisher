import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  CALL_COOLDOWN_MS,
  MAX_CALL_ATTEMPTS,
  createApproval,
  dispatchPublishApproved,
  evaluateEligibility,
  expireStaleApprovals,
  getApprovalByDate,
  getISTDate,
  updateApproval,
  type PublishApprovalRow,
} from '@/lib/approvals';
import {
  createWebhookToken,
  getPublicOrigin,
  getTwilioConfig,
  getWebhookSecret,
  placeApprovalCall,
} from '@/lib/twilio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FINAL_STATUSES = ['approved', 'rejected', 'expired'];

function json(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAuthorized(request: NextRequest, secret: string): boolean {
  const header = request.headers.get('authorization') || '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const alt = request.headers.get('x-cron-secret')?.trim() || '';
  const provided = bearer || alt;
  if (!provided) return false;
  return safeEqual(secret, provided);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}

/**
 * POST (or GET) /api/cron/publish-call
 *
 * Protected by CRON_SECRET (Authorization: Bearer <secret> or x-cron-secret).
 * Called at 11:30 / 13:30 / 15:30 IST (06:00 / 08:00 / 10:00 UTC) for the
 * three call attempts, plus a 17:30 IST (12:00 UTC) expiry sweep. Primary
 * trigger is the external scheduler (cron-job.org); approval-call.yml is the
 * backup.
 *
 * Optional JSON body: { "test": true } (or ?test=1) places a test call even on
 * a rest day / without an article. Test approvals are flagged is_test=true and
 * the publish workflow skips real publishing for them.
 */
async function handle(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return json({ ok: false, error: 'cron_not_configured' }, 500);
  }
  if (!isAuthorized(request, secret)) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }

  const now = new Date();
  const date = getISTDate(now);

  let body: Record<string, unknown> = {};
  try {
    const raw = await request.text();
    if (raw) body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const isTest = body.test === true || request.nextUrl.searchParams.get('test') === '1';

  // Housekeeping: expire stale rows from earlier dates (best effort).
  try {
    await expireStaleApprovals(date);
  } catch (error) {
    console.warn('expireStaleApprovals failed:', errorMessage(error));
  }

  let row: PublishApprovalRow | null;
  try {
    row = await getApprovalByDate(date);
  } catch (error) {
    return json({ ok: false, date, error: 'approval_store_error', detail: errorMessage(error) }, 500);
  }

  // Approved earlier but the repository_dispatch failed -> retry it now.
  if (row && row.status === 'approved' && !row.dispatched_at) {
    try {
      await dispatchPublishApproved({ date: row.date, approvalId: row.id, isTest: row.is_test });
      row = await updateApproval(row.id, {
        dispatched_at: new Date().toISOString(),
        last_error: null,
      });
      return json({
        ok: true,
        date,
        action: 'redispatched',
        approvalId: row.id,
        status: row.status,
      });
    } catch (error) {
      const message = errorMessage(error);
      row = await updateApproval(row.id, { last_error: message.slice(0, 300) }).catch(() => row);
      return json({ ok: false, date, error: 'dispatch_failed', detail: message }, 502);
    }
  }

  if (row && FINAL_STATUSES.includes(row.status)) {
    return json({
      ok: true,
      date,
      action: 'skipped',
      reason: `already_${row.status}`,
      approvalId: row.id,
      status: row.status,
      attempts: row.attempts,
    });
  }

  // Never let a test call take over a real approval that is already in progress.
  if (isTest && row && !row.is_test) {
    return json(
      { ok: false, date, action: 'skipped', reason: 'real_approval_in_progress', approvalId: row.id },
      409
    );
  }

  // Real calls require today's article + no LinkedIn post logged for today yet.
  if (!isTest) {
    try {
      const eligibility = await evaluateEligibility(date);
      if (!eligibility.eligible) {
        return json({
          ok: true,
          date,
          action: 'skipped',
          reason: eligibility.reason,
        });
      }
    } catch (error) {
      return json(
        { ok: false, date, error: 'eligibility_check_failed', detail: errorMessage(error) },
        502
      );
    }
  }

  if (!row) {
    try {
      row = await createApproval({ date, isTest });
    } catch (error) {
      return json({ ok: false, date, error: 'approval_store_error', detail: errorMessage(error) }, 500);
    }
  }

  if (row.attempts >= MAX_CALL_ATTEMPTS) {
    try {
      row = await updateApproval(row.id, { status: 'expired' });
    } catch (error) {
      return json({ ok: false, date, error: 'approval_store_error', detail: errorMessage(error) }, 500);
    }
    return json({
      ok: true,
      date,
      action: 'expired',
      reason: 'max_attempts_reached',
      approvalId: row.id,
      attempts: row.attempts,
      status: row.status,
    });
  }

  if (row.last_call_at) {
    const elapsed = now.getTime() - new Date(row.last_call_at).getTime();
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < CALL_COOLDOWN_MS) {
      return json({
        ok: true,
        date,
        action: 'skipped',
        reason: 'call_in_progress',
        approvalId: row.id,
        attempts: row.attempts,
      });
    }
  }

  const twilio = getTwilioConfig();
  if (!twilio) {
    return json({ ok: false, date, error: 'twilio_not_configured' }, 500);
  }

  const webhookSecret = getWebhookSecret();
  if (!webhookSecret) {
    return json({ ok: false, date, error: 'webhook_secret_not_configured' }, 500);
  }

  const origin = getPublicOrigin(request);
  const voiceToken = createWebhookToken(webhookSecret, 'voice', date);
  const voiceUrl = `${origin}/api/twilio/voice?date=${encodeURIComponent(date)}&t=${voiceToken}`;

  let callSid: string;
  try {
    const call = await placeApprovalCall(twilio, { url: voiceUrl });
    callSid = call.callSid;
  } catch (error) {
    const message = errorMessage(error);
    try {
      await updateApproval(row.id, { last_error: message.slice(0, 300) });
    } catch {
      // best effort
    }
    return json({ ok: false, date, error: 'twilio_call_failed', detail: message, approvalId: row.id }, 502);
  }

  const attempt = row.attempts + 1;
  const callSids = Array.isArray(row.call_sids) ? [...row.call_sids, callSid] : [callSid];
  try {
    row = await updateApproval(row.id, {
      attempts: attempt,
      status: 'calling',
      call_sids: callSids,
      last_call_at: now.toISOString(),
      last_error: null,
      ...(isTest ? { is_test: true } : {}),
    });
  } catch (error) {
    return json(
      {
        ok: false,
        date,
        error: 'call_placed_but_state_update_failed',
        callSid,
        detail: errorMessage(error),
      },
      500
    );
  }

  return json({
    ok: true,
    date,
    action: 'called',
    approvalId: row.id,
    attempt,
    maxAttempts: MAX_CALL_ATTEMPTS,
    callSid,
    test: row.is_test,
  });
}

export async function POST(request: NextRequest) {
  return handle(request);
}

export async function GET(request: NextRequest) {
  return handle(request);
}
