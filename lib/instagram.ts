/**
 * Instagram API with Unified Login (Facebook Login for Business)
 *
 * Server-side helpers for:
 *  - OAuth login URL (Facebook Login for Business dialog with config_id)
 *  - Authorization code -> Business Integration System User Access Token (SUAT)
 *  - Client business ID + assigned Instagram professional account lookup
 *  - Token storage in Supabase (`instagram_tokens`, service-role only)
 *
 * Docs: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
 *
 * IMPORTANT:
 *  - Never expose access tokens, app secret or service-role key to the client.
 *  - This module is only imported from server-side route handlers.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const INSTAGRAM_API_VERSION = (process.env.INSTAGRAM_API_VERSION || 'v27.0').trim();
export const INSTAGRAM_OAUTH_DIALOG_URL = 'https://www.facebook.com/dialog/oauth';
export const INSTAGRAM_GRAPH_BASE = 'https://graph.facebook.com';
export const INSTAGRAM_TOKEN_ROW_ID = 1;

export class InstagramApiError extends Error {
  status?: number;
  code?: number;

  constructor(message: string, options?: { status?: number; code?: number }) {
    super(message);
    this.name = 'InstagramApiError';
    this.status = options?.status;
    this.code = options?.code;
  }
}

export interface InstagramTokenRow {
  id: number;
  ig_user_id: string;
  username: string | null;
  account_type: string | null;
  client_business_id: string | null;
  config_id: string | null;
  access_token: string;
  token_type: string | null;
  permissions: string | null;
  expires_at: string | null;
  refreshed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface InstagramAccount {
  id: string;
  username: string | null;
}

export interface InstagramPublicConfigStatus {
  appId: boolean;
  appSecret: boolean;
  configId: boolean;
  redirectUri: boolean;
  tokenStore: boolean;
  apiVersion: string;
}

function cleanEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  if (!value) return null;
  if (/^(your-|placeholder|xxx)/i.test(value)) return null;
  return value;
}

/** Meta App ID (not the Instagram App ID). Accepts legacy INSTAGRAM_APP_ID alias. */
export function getMetaAppId(): string | null {
  return cleanEnv('META_APP_ID') || cleanEnv('INSTAGRAM_APP_ID');
}

/** Meta App Secret. Accepts legacy INSTAGRAM_APP_SECRET alias. Server-side only. */
export function getMetaAppSecret(): string | null {
  return cleanEnv('META_APP_SECRET') || cleanEnv('INSTAGRAM_APP_SECRET');
}

/** Facebook Login for Business configuration ID (created in API setup with Unified login). */
export function getLoginConfigId(): string | null {
  return cleanEnv('FB_LOGIN_CONFIG_ID') || cleanEnv('INSTAGRAM_CONFIG_ID');
}

function getUnifiedLoginConfig(): { appId: string; appSecret: string; configId: string } {
  const appId = getMetaAppId();
  const appSecret = getMetaAppSecret();
  const configId = getLoginConfigId();
  if (!appId || !appSecret) {
    throw new InstagramApiError(
      'Meta app is not configured. Set META_APP_ID and META_APP_SECRET (server-side only).'
    );
  }
  if (!configId) {
    throw new InstagramApiError(
      'Facebook Login for Business configuration is not configured. Set FB_LOGIN_CONFIG_ID.'
    );
  }
  return { appId, appSecret, configId };
}

function getSupabaseAdmin(): SupabaseClient | null {
  const url = cleanEnv('NEXT_PUBLIC_SUPABASE_URL');
  const serviceKey = cleanEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export function isInstagramTokenStoreConfigured(): boolean {
  return !!(cleanEnv('NEXT_PUBLIC_SUPABASE_URL') && cleanEnv('SUPABASE_SERVICE_ROLE_KEY'));
}

export function getInstagramConfigStatus(): InstagramPublicConfigStatus {
  return {
    appId: !!getMetaAppId(),
    appSecret: !!getMetaAppSecret(),
    configId: !!getLoginConfigId(),
    redirectUri: !!cleanEnv('INSTAGRAM_REDIRECT_URI'),
    tokenStore: isInstagramTokenStoreConfigured(),
    apiVersion: INSTAGRAM_API_VERSION,
  };
}

/**
 * Use INSTAGRAM_REDIRECT_URI when set (recommended - must match the redirect URL saved
 * in the Meta App Dashboard exactly). Otherwise derive it from the request origin.
 */
export function getInstagramRedirectUri(requestOrigin: string): string {
  return cleanEnv('INSTAGRAM_REDIRECT_URI') || `${requestOrigin.replace(/\/$/, '')}/api/auth/instagram/callback`;
}

/**
 * Facebook Login for Business dialog URL (Unified Login).
 * redirect_uri must exactly match a URL listed under the app's
 * Facebook Login for Business -> Settings -> Valid OAuth Redirect URIs
 * (and the Redirect URL saved in the configuration).
 * The user logs in with Instagram or Facebook, selects the business portfolio +
 * Instagram account, and approves the configuration permissions.
 */
export function buildInstagramAuthUrl(state: string, redirectUri: string): string {
  const { appId, configId } = getUnifiedLoginConfig();
  const url = new URL(INSTAGRAM_OAUTH_DIALOG_URL);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('config_id', configId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('override_default_response_type', 'true');
  url.searchParams.set('prompt', 'login');
  url.searchParams.set('state', state);
  return url.toString();
}

function graphUrl(path: string): string {
  const normalized = path.startsWith('/') ? path.slice(1) : path;
  return `${INSTAGRAM_GRAPH_BASE}/${INSTAGRAM_API_VERSION}/${normalized}`;
}

function extractErrorMessage(data: unknown, fallback: string): { message: string; code?: number } {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const nested = record.error;
    if (nested && typeof nested === 'object') {
      const err = nested as Record<string, unknown>;
      const message = typeof err.message === 'string' ? err.message : fallback;
      const code = typeof err.code === 'number' ? err.code : undefined;
      return { message, code };
    }
    if (typeof record.error_message === 'string') {
      const code = typeof record.code === 'number' ? record.code : undefined;
      return { message: record.error_message, code };
    }
    if (typeof record.message === 'string') {
      return { message: record.message };
    }
  }
  return { message: fallback };
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 300) };
  }
}

async function graphGetJson(url: string, accessToken: string, fallbackError: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    const { message, code } = extractErrorMessage(data, `${fallbackError} (HTTP ${response.status})`);
    throw new InstagramApiError(message, { status: response.status, code });
  }
  return data;
}

/**
 * Exchange the Facebook Login for Business authorization code for a
 * Business Integration System User Access Token (SUAT).
 * Uses the Meta App ID + Meta App Secret (NOT the Instagram App ID/Secret).
 */
export async function exchangeCodeForAccessToken(
  code: string,
  redirectUri: string
): Promise<{ accessToken: string; tokenType: string; expiresInSeconds: number | null }> {
  const { appId, appSecret } = getUnifiedLoginConfig();
  const url = new URL(graphUrl('oauth/access_token'));
  url.searchParams.set('client_id', appId);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('code', code.replace(/#_$/, ''));

  const response = await fetch(url.toString(), { cache: 'no-store' });
  const data = await parseJsonSafe(response);
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;

  if (!response.ok || typeof record.access_token !== 'string') {
    const { message, code: errorCode } = extractErrorMessage(
      data,
      `Token exchange failed (HTTP ${response.status})`
    );
    throw new InstagramApiError(message, { status: response.status, code: errorCode });
  }

  // SUAT configurations with "Never" expiration omit expires_in (or return 0).
  const rawExpires = Number(record.expires_in);
  const expiresInSeconds = Number.isFinite(rawExpires) && rawExpires > 0 ? rawExpires : null;

  return {
    accessToken: record.access_token,
    tokenType: typeof record.token_type === 'string' ? record.token_type : 'bearer',
    expiresInSeconds,
  };
}

/** Client business portfolio ID for the connected token. */
export async function fetchClientBusinessId(accessToken: string): Promise<string | null> {
  const url = new URL(graphUrl('me'));
  url.searchParams.set('fields', 'client_business_id');
  const data = await graphGetJson(url.toString(), accessToken, 'Failed to fetch client business ID');
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const value = record.client_business_id ?? record.id;
  return value ? String(value) : null;
}

/** Instagram professional accounts shared with the app for this token. */
export async function fetchAssignedInstagramAccounts(accessToken: string): Promise<InstagramAccount[]> {
  const url = new URL(graphUrl('me/assigned_instagram_accounts'));
  url.searchParams.set('fields', 'id,username');
  const data = await graphGetJson(
    url.toString(),
    accessToken,
    'Failed to fetch assigned Instagram accounts'
  );
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const rows = Array.isArray(record.data) ? record.data : [];
  return rows
    .map((row) => {
      if (!row || typeof row !== 'object') return null;
      const item = row as Record<string, unknown>;
      if (item.id === undefined || item.id === null) return null;
      return {
        id: String(item.id),
        username: typeof item.username === 'string' ? item.username : null,
      };
    })
    .filter((account): account is InstagramAccount => !!account);
}

/**
 * Pick the Instagram account to publish to. When several accounts are assigned,
 * set INSTAGRAM_USERNAME to choose one; otherwise the first account is used.
 */
export function pickInstagramAccount(accounts: InstagramAccount[]): InstagramAccount {
  if (accounts.length === 0) {
    throw new InstagramApiError(
      'No Instagram professional account is assigned to this token. In the login dialog, select your Instagram account.'
    );
  }
  const preferred = cleanEnv('INSTAGRAM_USERNAME')?.replace(/^@/, '').toLowerCase();
  if (preferred) {
    const match = accounts.find((account) => (account.username || '').toLowerCase() === preferred);
    if (match) return match;
    throw new InstagramApiError(
      `INSTAGRAM_USERNAME (@${preferred}) was not found among the assigned Instagram accounts (${accounts
        .map((a) => (a.username ? `@${a.username}` : a.id))
        .join(', ')}).`
    );
  }
  return accounts[0];
}

/**
 * Best-effort list of granted permissions for the token. Returns an empty array
 * when the endpoint is unavailable, so callers must treat it as informational.
 */
export async function fetchGrantedPermissions(accessToken: string): Promise<string[]> {
  try {
    const data = await graphGetJson(graphUrl('me/permissions'), accessToken, 'Failed to fetch permissions');
    const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const rows = Array.isArray(record.data) ? record.data : [];
    return rows
      .map((row) => (row && typeof row === 'object' ? (row as Record<string, unknown>) : null))
      .filter((row): row is Record<string, unknown> => !!row && row.status === 'granted')
      .map((row) => (typeof row.permission === 'string' ? row.permission : ''))
      .filter(Boolean);
  } catch (error) {
    console.warn(
      'Instagram permissions lookup skipped:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return [];
  }
}

/**
 * Upsert the single Instagram token row in Supabase.
 * The access token is never logged or returned to callers that expose it publicly.
 */
export async function saveInstagramToken(params: {
  igUserId: string;
  username?: string | null;
  clientBusinessId?: string | null;
  configId?: string | null;
  accessToken: string;
  tokenType?: string | null;
  permissions?: string[] | string | null;
  expiresInSeconds: number | null;
}): Promise<{ expiresAt: string | null }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new InstagramApiError(
      'Token store is not configured. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, then run the instagram_tokens SQL.'
    );
  }

  const now = new Date();
  const expiresAt =
    params.expiresInSeconds && params.expiresInSeconds > 0
      ? new Date(now.getTime() + params.expiresInSeconds * 1000).toISOString()
      : null;
  const permissions = Array.isArray(params.permissions)
    ? params.permissions.join(',') || null
    : params.permissions ?? null;

  const { error } = await supabase.from('instagram_tokens').upsert(
    {
      id: INSTAGRAM_TOKEN_ROW_ID,
      ig_user_id: params.igUserId,
      username: params.username ?? null,
      client_business_id: params.clientBusinessId ?? null,
      config_id: params.configId ?? null,
      access_token: params.accessToken,
      token_type: params.tokenType ?? 'bearer',
      permissions,
      expires_at: expiresAt,
      refreshed_at: now.toISOString(),
      updated_at: now.toISOString(),
    },
    { onConflict: 'id' }
  );

  if (error) {
    throw new InstagramApiError(
      `Failed to store Instagram token: ${error.message}. ` +
        'If the table is missing the Unified Login columns, re-run INSTAGRAM_SUPABASE_SQL.md.'
    );
  }

  return { expiresAt };
}

async function getStoredTokenRow(): Promise<InstagramTokenRow | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('instagram_tokens')
    .select(
      'id, ig_user_id, username, account_type, client_business_id, config_id, access_token, token_type, permissions, expires_at, refreshed_at, created_at, updated_at'
    )
    .eq('id', INSTAGRAM_TOKEN_ROW_ID)
    .maybeSingle();

  if (error) {
    throw new InstagramApiError(`Failed to read Instagram token from Supabase: ${error.message}`);
  }
  return (data as InstagramTokenRow | null) ?? null;
}

/**
 * Public-safe connection status (never includes the access token, business ID or secrets).
 */
export async function getInstagramConnectionStatus(): Promise<Record<string, unknown>> {
  const config = getInstagramConfigStatus();
  if (!config.tokenStore) {
    return { config, connected: false, error: 'Token store not configured (SUPABASE_SERVICE_ROLE_KEY missing).' };
  }

  let row: InstagramTokenRow | null;
  try {
    row = await getStoredTokenRow();
  } catch (error) {
    return {
      config,
      connected: false,
      error: error instanceof Error ? error.message : 'Failed to read Instagram token',
    };
  }

  if (!row) {
    return { config, connected: false, message: 'Not connected yet. Open /api/auth/instagram to connect.' };
  }

  const expiresAtMs = row.expires_at ? new Date(row.expires_at).getTime() : null;
  const expired = expiresAtMs !== null && (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now());
  return {
    config,
    connected: !expired,
    expired,
    igUserId: row.ig_user_id,
    username: row.username,
    permissions: row.permissions ? row.permissions.split(',') : [],
    neverExpires: !row.expires_at || Number.isNaN(expiresAtMs as number),
    expiresAt: row.expires_at,
    connectedAt: row.refreshed_at,
    updatedAt: row.updated_at,
  };
}
