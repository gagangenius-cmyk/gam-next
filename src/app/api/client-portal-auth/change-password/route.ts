import { NextRequest, NextResponse } from 'next/server';
import { requireClientAuth, isClientAuthError } from '@/lib/clientApiAuth';
import { ClientPortalService } from '@/services/client-portal-service';
import { checkRateLimit, recordFailedAttempt, clearRateLimit } from '@/lib/rateLimiter';

// Requires the current password (the temporary one on first login) so a hijacked or left-open portal session
// cannot silently take over the client's account. Wrong guesses are rate-limited per client.
export async function POST(request: NextRequest) {
  const client = requireClientAuth(request);
  if (isClientAuthError(client)) return client;

  try {
    const { currentPassword, newPassword } = await request.json() as Record<string, unknown>;
    if (!currentPassword) {
      return NextResponse.json({ error: 'Current password is required' }, { status: 400 });
    }
    if (!newPassword || String(newPassword).length < 8) {
      return NextResponse.json({ error: 'New password must be at least 8 characters' }, { status: 400 });
    }

    const rateLimitKey = `client-change-password:${client.leadId}`;
    const rateLimit = await checkRateLimit(rateLimitKey);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many attempts. Please try again in a few minutes.' },
        { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
      );
    }

    if (!(await ClientPortalService.verifyCurrentPassword(client.leadId, String(currentPassword)))) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json({ error: 'Current password is incorrect' }, { status: 400 });
    }
    await clearRateLimit(rateLimitKey);

    await ClientPortalService.changePassword(client.leadId, String(newPassword));
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Client portal change-password error:', error);
    return NextResponse.json({ error: 'Failed to change password' }, { status: 500 });
  }
}
