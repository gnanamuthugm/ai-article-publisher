import { NextRequest, NextResponse } from 'next/server';
import { MAX_CALL_ATTEMPTS, getApprovalByDate, getISTDate } from '@/lib/approvals';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/approvals/status?date=YYYY-MM-DD
 *
 * Public-safe approval gate status (no secrets, no phone numbers, no call SIDs).
 * Defaults to today's IST date.
 */
export async function GET(request: NextRequest) {
  const date = request.nextUrl.searchParams.get('date') || getISTDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      { error: 'invalid_date', hint: 'Use YYYY-MM-DD' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const row = await getApprovalByDate(date);
    return NextResponse.json(
      {
        date,
        found: !!row,
        status: row?.status ?? null,
        attempts: row?.attempts ?? 0,
        maxAttempts: MAX_CALL_ATTEMPTS,
        isTest: row?.is_test ?? false,
        approvedAt: row?.approved_at ?? null,
        dispatchedAt: row?.dispatched_at ?? null,
        lastCallAt: row?.last_call_at ?? null,
        lastError: row?.last_error ?? null,
        updatedAt: row?.updated_at ?? null,
        checkedAt: new Date().toISOString(),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to read approval status';
    console.error('Approval status error:', message);
    return NextResponse.json(
      { date, found: false, error: message, checkedAt: new Date().toISOString() },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
