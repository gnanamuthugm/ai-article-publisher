/**
 * Twilio Voice helpers for the publish-approval phone call gate.
 *
 * Server-side only:
 *  - Twilio REST call placement (Account SID + Auth Token, HTTP Basic)
 *  - X-Twilio-Signature validation for incoming webhooks
 *  - TwiML response helpers
 *
 * Secrets are read from process.env and never logged or returned to clients.
 */

import crypto from 'node:crypto';
import { NextResponse } from 'next/server';

export const TWILIO_API_BASE = 'https://api.twilio.com/2010-04-01';
export const TWILIO_VOICE = 'Polly.Raveena';
export const TWILIO_LANGUAGE = 'en-IN';

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  approverPhone: string;
}

function cleanEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  if (!value) return null;
  if (/^(your-|placeholder|xxx)/i.test(value)) return null;
  return value;
}

/** Auth token alone — enough to validate incoming Twilio webhook signatures. */
export function getTwilioAuthToken(): string | null {
  return cleanEnv('TWILIO_AUTH_TOKEN');
}

/** Full outbound-call config. Returns null when any required variable is missing. */
export function getTwilioConfig(): TwilioConfig | null {
  const accountSid = cleanEnv('TWILIO_ACCOUNT_SID');
  const authToken = cleanEnv('TWILIO_AUTH_TOKEN');
  const fromNumber = cleanEnv('TWILIO_FROM_NUMBER');
  const approverPhone = cleanEnv('APPROVER_PHONE_NUMBER');
  if (!accountSid || !authToken || !fromNumber || !approverPhone) return null;
  return { accountSid, authToken, fromNumber, approverPhone };
}

/** Public-safe config booleans (never includes SID/token/number values). */
export function getTwilioConfigStatus() {
  return {
    accountSid: !!cleanEnv('TWILIO_ACCOUNT_SID'),
    authToken: !!cleanEnv('TWILIO_AUTH_TOKEN'),
    fromNumber: !!cleanEnv('TWILIO_FROM_NUMBER'),
    approverPhone: !!cleanEnv('APPROVER_PHONE_NUMBER'),
  };
}

/**
 * Twilio webhook signature (X-Twilio-Signature):
 * HMAC-SHA1(authToken, url + sorted(paramKey + paramValue)) -> base64.
 * @see https://www.twilio.com/docs/usage/requests-to-twilio#validate-a-twilio-request
 */
export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>
): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + (params[key] ?? ''), url);
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

export function isValidTwilioSignature(options: {
  authToken: string;
  signature: string | null | undefined;
  url: string;
  params: Record<string, string>;
}): boolean {
  const { authToken, signature, url, params } = options;
  if (!authToken || !signature) return false;
  const expected = computeTwilioSignature(authToken, url, params);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Debug helper: when a Twilio signature does not validate, try common URL /
 * parameter encodings and report which (if any) matches. Never exposes the
 * auth token or signature — only variant labels, param key names and lengths.
 */
export function diagnoseTwilioSignature(options: {
  authToken: string;
  signature: string | null | undefined;
  url: string;
  rawBody: string;
  parsed: Record<string, string>;
}): string {
  const { authToken, signature, url, rawBody, parsed } = options;
  if (!signature) return `keys=[${Object.keys(parsed).sort().join(',')}] bodyLen=${rawBody.length} sig=missing`;
  const matches: string[] = [];
  const check = (name: string, u: string, p: Record<string, string>, algo: 'sha1' | 'sha256' = 'sha1') => {
    try {
      const data = Object.keys(p)
        .sort()
        .reduce((acc, key) => acc + key + (p[key] ?? ''), u);
      const digest = crypto.createHmac(algo, authToken).update(Buffer.from(data, 'utf8')).digest('base64');
      if (digest === signature) matches.push(name);
    } catch {
      // ignore variant errors
    }
  };

  const noQuery = url.split('?')[0];
  let query: Record<string, string> = {};
  try {
    const search = new URL(url).searchParams;
    query = Object.fromEntries(search.entries());
  } catch {
    query = {};
  }
  const merged = { ...query, ...parsed };
  const mergedParsedWins = { ...parsed, ...query };
  const rawPairs: Record<string, string> = {};
  rawBody
    .split('&')
    .filter(Boolean)
    .forEach((pair) => {
      const idx = pair.indexOf('=');
      const key = idx < 0 ? pair : pair.slice(0, idx);
      const val = idx < 0 ? '' : pair.slice(idx + 1);
      if (rawPairs[key] === undefined) rawPairs[key] = val;
    });

  const variants: Array<[string, string, Record<string, string>]> = [
    ['url+parsed', url, parsed],
    ['noquery+parsed', noQuery, parsed],
    ['url+empty', url, {}],
    ['noquery+empty', noQuery, {}],
    ['url+mergedquery', url, merged],
    ['noquery+mergedquery', noQuery, merged],
    ['url+mergedquery2', url, mergedParsedWins],
    ['noquery+rawencoded', noQuery, rawPairs],
    ['url+rawencoded', url, rawPairs],
    ['http+parsed', url.replace(/^https:/, 'http:'), parsed],
    ['http+rawencoded', noQuery.replace(/^https:/, 'http:'), rawPairs],
  ];
  for (const [name, u, p] of variants) {
    check(name, u, p, 'sha1');
    check(`${name}:sha256`, u, p, 'sha256');
  }
  return (
    `keys=[${Object.keys(parsed).sort().join(',')}] bodyLen=${rawBody.length} ` +
    `match=[${matches.join('|') || 'none'}] rawFirst=${rawBody.slice(0, 40).replace(/[^A-Za-z0-9=&%_+.-]/g, '?')}`
  );
}

/**
 * Signed-URL token used on the webhook URLs we hand to Twilio
 * (/api/twilio/voice?...&t=..., /api/twilio/collect?...&t=...).
 *
 * Twilio's X-Twilio-Signature header was observed missing on trial-account
 * webhooks, so the routes accept EITHER a valid Twilio signature OR this
 * HMAC-SHA256 token. The secret is server-side only (CRON_SECRET).
 */
export function getWebhookSecret(): string | null {
  return cleanEnv('WEBHOOK_TOKEN_SECRET') || cleanEnv('CRON_SECRET') || cleanEnv('TWILIO_AUTH_TOKEN');
}

export function createWebhookToken(
  secret: string,
  scope: 'voice' | 'collect',
  date: string
): string {
  return crypto.createHmac('sha256', secret).update(`${scope}:${date}`, 'utf8').digest('hex');
}

export function isValidWebhookToken(
  secret: string,
  scope: 'voice' | 'collect',
  date: string,
  token: string | null | undefined
): boolean {
  if (!token) return false;
  const expected = createWebhookToken(secret, scope, date);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(token, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Escape text for XML/TwiML content and attribute values. */
export function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Build the public origin of the current request (x-forwarded-* aware). */
export function getPublicOrigin(request: Request): string {
  const fromEnv = cleanEnv('APP_BASE_URL');
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  const headers = request.headers;
  const proto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
  const host =
    headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    headers.get('host') ||
    new URL(request.url).host;
  return `${proto}://${host}`;
}

/** Exact URL Twilio requested — required input for signature validation. */
export function getRequestUrl(request: Request): string {
  const { pathname, search } = new URL(request.url);
  return `${getPublicOrigin(request)}${pathname}${search}`;
}

/** Parse an application/x-www-form-urlencoded Twilio request body. */
export async function parseFormParams(request: Request): Promise<Record<string, string>> {
  const params: Record<string, string> = {};
  try {
    const raw = await request.text();
    if (!raw) return params;
    for (const [key, value] of new URLSearchParams(raw)) {
      if (params[key] === undefined) params[key] = value;
    }
  } catch {
    // Malformed body: return whatever was parsed (likely empty).
  }
  return params;
}

export function xmlResponse(xml: string, status = 200): NextResponse {
  return new NextResponse(xml, {
    status,
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/** Simple <Say> + <Hangup/> TwiML document. */
export function sayAndHangup(text: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="${TWILIO_VOICE}" language="${TWILIO_LANGUAGE}">${escapeXml(text)}</Say>
  <Hangup/>
</Response>`;
}

/**
 * Place the approval call via Twilio REST API.
 * The call answers with the TwiML served at `url` (our /api/twilio/voice route).
 */
export async function placeApprovalCall(
  config: TwilioConfig,
  options: { url: string }
): Promise<{ callSid: string; status: string | null }> {
  // Trial accounts reject extra parameters (e.g. Timeout) with:
  // "Invalid or disallowed parameters provided - trial accounts have limited
  // parameter access". Send only the minimal trio the Twilio Console itself
  // uses (To/From/Url); Twilio defaults Method to POST and Timeout to 60s.
  const body = new URLSearchParams({
    To: config.approverPhone,
    From: config.fromNumber,
    Url: options.url,
  });

  const auth = Buffer.from(`${config.accountSid}:${config.authToken}`, 'utf8').toString('base64');
  const response = await fetch(
    `${TWILIO_API_BASE}/Accounts/${encodeURIComponent(config.accountSid)}/Calls.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
      cache: 'no-store',
    }
  );

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || typeof data.sid !== 'string') {
    const detail =
      typeof data.message === 'string'
        ? data.message
        : data.code !== undefined
          ? `Twilio error code ${String(data.code)}`
          : 'unknown error';
    throw new Error(`Twilio call failed (HTTP ${response.status}): ${detail}`);
  }
  return { callSid: data.sid, status: typeof data.status === 'string' ? data.status : null };
}
