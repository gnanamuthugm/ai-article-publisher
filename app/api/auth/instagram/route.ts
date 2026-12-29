import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import {
  buildInstagramAuthUrl,
  getInstagramConfigStatus,
  getInstagramRedirectUri,
  InstagramApiError,
} from '@/lib/instagram';

export const dynamic = 'force-dynamic';

const STATE_COOKIE = 'ig_oauth_state';

/**
 * GET /api/auth/instagram
 * Starts the Instagram API with Unified Login flow (Facebook Login for Business
 * dialog with config_id). Open this URL in a browser while logged in to the
 * Instagram professional account / business portfolio that owns it.
 */
export async function GET(request: NextRequest) {
  const config = getInstagramConfigStatus();

  if (!config.appId || !config.appSecret || !config.configId) {
    const missing = [
      !config.appId ? 'META_APP_ID' : null,
      !config.appSecret ? 'META_APP_SECRET' : null,
      !config.configId ? 'FB_LOGIN_CONFIG_ID' : null,
    ].filter(Boolean);
    return NextResponse.json(
      {
        success: false,
        error: 'not_configured',
        message:
          `Instagram OAuth is not configured. Missing server-side env: ${missing.join(', ')}. ` +
          'Add them in Vercel / .env.local (never expose them to the browser).',
        config,
      },
      { status: 500 }
    );
  }

  try {
    const redirectUri = getInstagramRedirectUri(request.nextUrl.origin);
    const state = crypto.randomBytes(24).toString('hex');
    const authUrl = buildInstagramAuthUrl(state, redirectUri);

    const response = NextResponse.redirect(authUrl);
    response.cookies.set(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/api/auth/instagram',
      maxAge: 600,
    });
    return response;
  } catch (error) {
    console.error('Instagram OAuth start error:', error instanceof Error ? error.message : error);
    const message = error instanceof InstagramApiError ? error.message : 'Failed to start Instagram OAuth';
    return NextResponse.json({ success: false, error: 'oauth_start_failed', message }, { status: 500 });
  }
}
