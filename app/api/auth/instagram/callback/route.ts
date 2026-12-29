import { NextRequest, NextResponse } from 'next/server';
import {
  exchangeCodeForAccessToken,
  fetchAssignedInstagramAccounts,
  fetchClientBusinessId,
  fetchGrantedPermissions,
  getInstagramConfigStatus,
  getInstagramRedirectUri,
  getLoginConfigId,
  isInstagramTokenStoreConfigured,
  InstagramApiError,
  pickInstagramAccount,
  saveInstagramToken,
} from '@/lib/instagram';

export const dynamic = 'force-dynamic';

const STATE_COOKIE = 'ig_oauth_state';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlPage(title: string, body: string, status = 200): NextResponse {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:#0d1117; color:#e6edf3; margin:0; padding:40px 16px; }
  .card { max-width:640px; margin:0 auto; background:#161b22; border:1px solid #30363d; border-radius:12px; padding:28px; }
  h1 { font-size:22px; margin:0 0 16px; }
  p, li { line-height:1.6; color:#c9d1d9; }
  code { background:#21262d; padding:2px 6px; border-radius:4px; font-size:13px; }
  .ok { color:#3fb950; font-weight:600; }
  .warn { color:#d29922; font-weight:600; }
  .err { color:#f85149; font-weight:600; }
  table { width:100%; border-collapse:collapse; margin:16px 0; }
  td { padding:8px 10px; border-bottom:1px solid #30363d; vertical-align:top; word-break:break-word; }
  td:first-child { color:#8b949e; width:38%; }
  a { color:#58a6ff; }
</style>
</head>
<body><div class="card">${body}</div></body>
</html>`;
  return new NextResponse(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function clearStateCookie(response: NextResponse): NextResponse {
  response.cookies.set(STATE_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/auth/instagram',
    maxAge: 0,
  });
  return response;
}

/**
 * GET /api/auth/instagram/callback
 * Meta redirects here with ?code=...&state=... after the Facebook Login for
 * Business dialog (Instagram API with Unified Login).
 *
 * This route must stay server-side only: it uses the Meta app secret and the
 * Supabase service-role key. The access token is stored in Supabase and is
 * never rendered in the HTML response or logged.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const error = searchParams.get('error');
  const errorDescription = searchParams.get('error_description') || searchParams.get('error_reason');
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const cookieState = request.cookies.get(STATE_COOKIE)?.value;

  if (error) {
    console.warn('Instagram OAuth denied/failed:', error, errorDescription || '');
    const body = `
      <h1 class="err">Instagram connection cancelled</h1>
      <p>Meta returned: <code>${escapeHtml(error)}</code>${errorDescription ? ` &mdash; ${escapeHtml(errorDescription)}` : ''}</p>
      <p>You can close this page and <a href="/api/auth/instagram">try connecting again</a>.</p>`;
    return clearStateCookie(htmlPage('Instagram connection cancelled', body, 400));
  }

  if (!code) {
    const body = `
      <h1 class="err">Missing authorization code</h1>
      <p>Meta did not send an authorization code. Start again from <a href="/api/auth/instagram">/api/auth/instagram</a>.</p>`;
    return clearStateCookie(htmlPage('Instagram connection failed', body, 400));
  }

  if (!state || !cookieState || state !== cookieState) {
    console.warn('Instagram OAuth state mismatch');
    const body = `
      <h1 class="err">Invalid OAuth state</h1>
      <p>The login attempt could not be verified (state mismatch or expired). Please start again from <a href="/api/auth/instagram">/api/auth/instagram</a>.</p>`;
    return clearStateCookie(htmlPage('Instagram connection failed', body, 400));
  }

  if (!isInstagramTokenStoreConfigured()) {
    const body = `
      <h1 class="err">Token store is not configured</h1>
      <p>Add <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>SUPABASE_SERVICE_ROLE_KEY</code> to Vercel (and run the <code>instagram_tokens</code> SQL in Supabase), then try again.</p>
      <p>The authorization code was not used. Start again from <a href="/api/auth/instagram">/api/auth/instagram</a>.</p>`;
    return clearStateCookie(htmlPage('Instagram connection failed', body, 500));
  }

  try {
    const redirectUri = getInstagramRedirectUri(request.nextUrl.origin);
    const token = await exchangeCodeForAccessToken(code, redirectUri);
    const clientBusinessId = await fetchClientBusinessId(token.accessToken);
    const accounts = await fetchAssignedInstagramAccounts(token.accessToken);
    const account = pickInstagramAccount(accounts);
    const permissions = await fetchGrantedPermissions(token.accessToken);

    const saved = await saveInstagramToken({
      igUserId: account.id,
      username: account.username,
      clientBusinessId,
      configId: getLoginConfigId(),
      accessToken: token.accessToken,
      tokenType: token.tokenType,
      permissions,
      expiresInSeconds: token.expiresInSeconds,
    });

    const config = getInstagramConfigStatus();
    const expiryText = saved.expiresAt
      ? new Date(saved.expiresAt).toUTCString()
      : 'Never (System User access token)';
    const missingEnv = [
      !config.appId ? 'META_APP_ID' : null,
      !config.appSecret ? 'META_APP_SECRET' : null,
      !config.configId ? 'FB_LOGIN_CONFIG_ID' : null,
      !config.redirectUri ? 'INSTAGRAM_REDIRECT_URI' : null,
      !config.tokenStore ? 'SUPABASE_SERVICE_ROLE_KEY' : null,
    ].filter(Boolean);

    console.log(
      `Instagram OAuth connected: @${account.username ?? 'unknown'} (IG user ${account.id}, business ${clientBusinessId ?? 'unknown'}), token stored in Supabase${saved.expiresAt ? `, expires ${saved.expiresAt}` : ' (never expires)'}`
    );

    const hasPublishPermission = permissions.includes('instagram_content_publish');
    const permissionNote =
      permissions.length === 0
        ? '<p class="warn">Could not verify granted permissions automatically. Make sure <code>instagram_content_publish</code> is enabled in the configuration.</p>'
        : hasPublishPermission
          ? '<p class="ok">Content publishing permission granted ✓</p>'
          : '<p class="warn">Warning: <code>instagram_content_publish</code> was not granted. Enable it in the configuration (Edit permissions) and reconnect.</p>';

    const body = `
      <h1><span class="ok">✓ Instagram connected</span></h1>
      <p>The System User access token was stored securely in Supabase. It is not shown here.</p>
      <table>
        <tr><td>Instagram account</td><td>${account.username ? `@${escapeHtml(account.username)}` : '(username not returned)'}</td></tr>
        <tr><td>Instagram professional account ID</td><td><code>${escapeHtml(account.id)}</code></td></tr>
        <tr><td>Business portfolio ID</td><td><code>${clientBusinessId ? escapeHtml(clientBusinessId) : '(not returned)'}</code></td></tr>
        <tr><td>Token expires</td><td>${escapeHtml(expiryText)}</td></tr>
        <tr><td>Granted permissions</td><td>${permissions.length ? permissions.map(escapeHtml).join(', ') : '(not verifiable via API)'}</td></tr>
      </table>
      ${permissionNote}
      ${
        missingEnv.length
          ? `<p class="warn">Recommended env vars still missing: ${missingEnv.map((v) => `<code>${v}</code>`).join(', ')}</p>`
          : ''
      }
      <p>Next: verify the connection at <a href="/api/auth/instagram/status">/api/auth/instagram/status</a>. Automatic publishing will use this token from Supabase (or the <code>INSTAGRAM_ACCESS_TOKEN</code> fallback if configured).</p>
      <p>You can close this page now.</p>`;

    return clearStateCookie(htmlPage('Instagram connected', body, 200));
  } catch (error) {
    // Never log token values or full request URLs - only safe error messages.
    const message =
      error instanceof InstagramApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : 'Unknown error during Instagram OAuth callback';
    console.error('Instagram OAuth callback error:', message);

    const body = `
      <h1 class="err">Instagram connection failed</h1>
      <p>${escapeHtml(message)}</p>
      <p>Check the Vercel function logs for details (no secrets are logged), then start again from <a href="/api/auth/instagram">/api/auth/instagram</a>.</p>`;
    return clearStateCookie(htmlPage('Instagram connection failed', body, 500));
  }
}
