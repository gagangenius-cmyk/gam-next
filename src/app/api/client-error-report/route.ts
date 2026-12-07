import { NextRequest, NextResponse } from 'next/server';
import { captureError } from '@/lib/errorTracking';
import { checkRateLimit, recordFailedAttempt, getClientIp } from '@/lib/rateLimiter';

// Receives crashes from the client-side error boundaries (src/app/error.tsx,
// src/app/global-error.tsx - both 'use client' components that can't import
// errorTracking.ts directly, since it uses Node's `crypto`, which can't be
// bundled into client code). Deliberately public (no auth): a crash can
// happen before/during login, and the whole point is to hear about it
// regardless of session state. No-ops safely (via captureError) when
// SENTRY_DSN isn't configured.
//
// Because it is public, it is throttled per IP and every field is truncated, so it can't be used to flood the
// error tracker (and burn its quota) or push megabyte payloads through the server.
const REPORT_RATE_LIMIT = { windowMs: 10 * 60 * 1000, maxAttempts: 30 };
const MAX_BODY_BYTES = 32 * 1024;
const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : undefined);

export async function POST(request: NextRequest) {
  try {
    if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) {
      return NextResponse.json({ success: true });
    }
    const rateLimitKey = `client-error-report:${getClientIp(request)}`;
    const rateLimit = await checkRateLimit(rateLimitKey, REPORT_RATE_LIMIT);
    if (!rateLimit.allowed) return NextResponse.json({ success: true });
    await recordFailedAttempt(rateLimitKey, REPORT_RATE_LIMIT);

    const body = await request.json();
    const message = clip(body?.message, 1000) || 'Unknown client error';
    captureError(new Error(message), {
      route: 'client:error-boundary',
      extra: { digest: clip(body?.digest, 200), url: clip(body?.url, 2000), stack: clip(body?.stack, 8000) },
    });
    return NextResponse.json({ success: true });
  } catch {
    // Never let a broken error report itself become a visible failure.
    return NextResponse.json({ success: true });
  }
}
