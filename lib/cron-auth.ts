import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

/** JSON response with no-store caching (for cron endpoints). */
export function cronJson(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Cron endpoints are protected by CRON_SECRET.
 * Accepted: `Authorization: Bearer <secret>` or `x-cron-secret: <secret>`.
 */
export function isCronAuthorized(request: NextRequest, secret: string): boolean {
  const header = request.headers.get('authorization') || '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const alt = request.headers.get('x-cron-secret')?.trim() || '';
  const provided = bearer || alt;
  if (!provided) return false;
  return safeEqual(secret, provided);
}

export function getCronSecret(): string {
  return process.env.CRON_SECRET?.trim() || '';
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}
