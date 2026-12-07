import { NextRequest, NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize, connectDB } from '@/lib/sequelize';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { getMetaTokenStatus, setMetaPageAccessToken, setMetaConversionsAccessToken } from '@/lib/meta/token-store';
import { inspectToken, checkMetaTokens } from '@/lib/meta/token-manager';

let dbReady = false;
async function ensureDB() {
  if (!dbReady) { await connectDB(); dbReady = true; }
}

export async function GET(request: NextRequest) {
  const auth = requireAuth(request, ['admin.access', 'marketing.manage']);
  if (isAuthError(auth)) return auth;
  await ensureDB();

  const [row] = await sequelize.query<{
    id: number;
    is_enabled: number;
    page_id: string;
    page_name: string;
    ad_account_id: string;
    graph_api_version: string;
    default_branch: string;
    default_lead_source: string;
    default_utm_source: string;
    last_webhook_at: string;
    last_campaign_sync_at: string;
    updated_at: string;
  }>(
    `SELECT id, is_enabled, page_id, page_name, ad_account_id, graph_api_version,
            default_branch, default_lead_source, default_utm_source,
            last_webhook_at, last_campaign_sync_at, updated_at
     FROM crm_meta_settings WHERE id = 1 LIMIT 1`,
    { type: QueryTypes.SELECT }
  );

  const tokenStatus = await getMetaTokenStatus();

  // Never expose token values — only where each one currently comes from
  return NextResponse.json({
    settings: row ?? null,
    tokenStatus,
    envStatus: {
      appId: process.env.META_APP_ID ? '✓ set' : '✗ missing',
      appSecret: process.env.META_APP_SECRET ? '✓ set' : '✗ missing',
      webhookVerifyToken: process.env.META_WEBHOOK_VERIFY_TOKEN ? '✓ set' : '✗ missing',
      pageAccessToken: tokenStatus.pageTokenSource === 'missing' ? '✗ missing' : `✓ set (${tokenStatus.pageTokenSource})`,
      conversionsAccessToken: tokenStatus.conversionsTokenSource === 'missing' ? '✗ missing' : `✓ set (${tokenStatus.conversionsTokenSource})`,
      graphApiVersion: process.env.META_GRAPH_API_VERSION || 'v21.0 (default)',
      crmEndpoint: 'Direct database insert (no HTTP call)',
    },
  });
}

export async function PUT(request: NextRequest) {
  const auth = requireAuth(request, ['admin.access', 'marketing.manage']);
  if (isAuthError(auth)) return auth;
  await ensureDB();

  const body = await request.json() as {
    is_enabled?: number;
    page_id?: string;
    page_name?: string;
    ad_account_id?: string;
    graph_api_version?: string;
    default_branch?: string;
    default_lead_source?: string;
    default_utm_source?: string;
    page_access_token?: string;
    conversions_access_token?: string;
  };

  // Secret fields: only touch them when the form actually sent a new value —
  // an empty/omitted field means "leave the current token alone", not "clear
  // it", since the settings page never round-trips the real token back out.
  // A stored token overrides the env one, so never store one Meta rejects (a
  // partial paste, or a browser autofilling a saved password into the field).
  const pageToken = body.page_access_token?.trim() || '';
  const conversionsToken = body.conversions_access_token?.trim() || '';
  for (const [label, token, requirePage] of [
    ['Page Access Token', pageToken, true],
    ['Conversions API Access Token', conversionsToken, false],
  ] as const) {
    if (!token) continue;
    const info = await inspectToken(token);
    if (!info) {
      return NextResponse.json({ error: `Could not reach Meta to verify the ${label}. Nothing was saved; try again.` }, { status: 502 });
    }
    if (!info.valid) {
      return NextResponse.json({ error: `Meta rejected the ${label}${info.error ? `: ${info.error}` : ''}. Nothing was saved.` }, { status: 400 });
    }
    if (info.appId && process.env.META_APP_ID && info.appId !== process.env.META_APP_ID) {
      return NextResponse.json({ error: `The ${label} belongs to a different Meta app. Nothing was saved.` }, { status: 400 });
    }
    if (requirePage && info.type !== 'PAGE') {
      return NextResponse.json({ error: `The ${label} is a ${info.type ?? 'non-Page'} token; paste a Page token, or use "Reconnect with Facebook". Nothing was saved.` }, { status: 400 });
    }
  }
  if (pageToken) await setMetaPageAccessToken(pageToken);
  if (conversionsToken) await setMetaConversionsAccessToken(conversionsToken);
  if (pageToken || conversionsToken) {
    // Re-check now so the Facebook Connection card reflects the new token immediately.
    await checkMetaTokens({ force: true }).catch(() => {});
  }

  await sequelize.query(
    `UPDATE crm_meta_settings
     SET is_enabled          = :is_enabled,
         page_id             = :page_id,
         page_name           = :page_name,
         ad_account_id       = :ad_account_id,
         graph_api_version   = :graph_api_version,
         default_branch      = :default_branch,
         default_lead_source = :default_lead_source,
         default_utm_source  = :default_utm_source,
         updated_at          = NOW()
     WHERE id = 1`,
    {
      replacements: {
        is_enabled: body.is_enabled ?? 0,
        page_id: body.page_id ?? null,
        page_name: body.page_name ?? null,
        ad_account_id: body.ad_account_id ?? null,
        graph_api_version: body.graph_api_version || 'v21.0',
        default_branch: body.default_branch ?? null,
        default_lead_source: body.default_lead_source || 'Facebook Lead Ads',
        default_utm_source: body.default_utm_source || 'Facebook Lead Ads',
      },
      type: QueryTypes.UPDATE,
    }
  );

  return NextResponse.json({ success: true });
}
