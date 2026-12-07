import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/sequelize';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { logAudit } from '@/lib/auditLog';
import { captureError } from '@/lib/errorTracking';
import {
  checkMetaTokens,
  connectMetaWithUserToken,
  readStoredTokenHealth,
  MetaConnectError,
} from '@/lib/meta/token-manager';

const PERMISSIONS = ['admin.access', 'marketing.manage'];

let dbReady = false;
async function ensureDB() {
  if (!dbReady) { await connectDB(); dbReady = true; }
}

/** Public SDK settings for the "Reconnect with Facebook" button (the app id is public by design). */
function sdkConfig() {
  return {
    appId: process.env.META_APP_ID || '',
    graphApiVersion: process.env.META_GRAPH_API_VERSION || 'v21.0',
  };
}

/**
 * GET /api/admin/meta-leads/connection[?refresh=1]
 * Token health (never token values). refresh=1 asks Meta now and renews what it can.
 */
export async function GET(request: NextRequest) {
  const auth = requireAuth(request, PERMISSIONS);
  if (isAuthError(auth)) return auth;
  await ensureDB();

  const refresh = new URL(request.url).searchParams.get('refresh') === '1';
  try {
    const health = refresh ? await checkMetaTokens({ force: true }) : (await readStoredTokenHealth()) ?? await checkMetaTokens({ force: true });
    return NextResponse.json({ health, sdk: sdkConfig() });
  } catch (error) {
    captureError(error, { route: 'GET /api/admin/meta-leads/connection' });
    return NextResponse.json({ error: 'Could not check the Meta connection' }, { status: 500 });
  }
}

/**
 * POST /api/admin/meta-leads/connection  { accessToken }
 * Finishes "Reconnect with Facebook": the short-lived token from FB.login is
 * exchanged server-side (the app secret never reaches the browser) and the
 * resulting long-lived user token + Page token are stored encrypted.
 */
export async function POST(request: NextRequest) {
  const auth = requireAuth(request, PERMISSIONS);
  if (isAuthError(auth)) return auth;
  await ensureDB();

  const body = await request.json().catch(() => null) as { accessToken?: unknown } | null;
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken.trim() : '';
  if (!accessToken || accessToken.length > 1024) {
    return NextResponse.json({ success: false, error: 'Missing Facebook login token' }, { status: 400 });
  }

  try {
    const health = await connectMetaWithUserToken(accessToken);
    // Record that it happened - never the token.
    void logAudit({
      entityType: 'meta_lead_ads',
      entityId: 'connection',
      action: 'reconnect',
      summary: `Meta connection renewed via Facebook login (Page token ${health.page.valid ? 'valid' : 'invalid'})`,
      actorId: auth.id,
      actorRole: auth.roleName,
    });
    return NextResponse.json({ success: true, health });
  } catch (error) {
    if (error instanceof MetaConnectError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    captureError(error, { route: 'POST /api/admin/meta-leads/connection' });
    return NextResponse.json({ success: false, error: 'Reconnecting to Meta failed' }, { status: 500 });
  }
}
