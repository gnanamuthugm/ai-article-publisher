import { NextResponse } from 'next/server';
import { getInstagramConnectionStatus } from '@/lib/instagram';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/instagram/status
 * Returns a public-safe view of the Instagram connection:
 * config booleans + connected account info + token expiry.
 * Never returns the access token, app secret or service-role key.
 */
export async function GET() {
  try {
    const status = await getInstagramConnectionStatus();
    return NextResponse.json(
      { ...status, checkedAt: new Date().toISOString() },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to check Instagram status';
    console.error('Instagram status error:', message);
    return NextResponse.json(
      { connected: false, error: message, checkedAt: new Date().toISOString() },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
