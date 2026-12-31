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
