/**
 * Meta token lifecycle: checks every token with Meta's debug_token, renews what can
 * be renewed before it expires, and alerts admins about what cannot.
 *
 * What can be automated (Meta's rules, not ours):
 *  - A long-lived *user* token (~60 days) is re-exchanged for a fresh one when it is
 *    within 14 days of expiring.
 *  - The *Page* token is re-derived from that user token whenever it is invalid
 *    (password change, revoked session) or about to stop working - but only replaced
 *    when the new one actually lasts longer.
 * What cannot: "data access" expires 90 days after a person last logged in to the
 * app, and only a new login renews it. checkMetaTokens() raises an alert 14 days
 * ahead with the date, and "Reconnect with Facebook" on the settings page
 * (connectMetaWithUserToken) renews everything in one click. A Business Manager
 * *system user* token has neither expiry and needs no reconnecting at all.
 *
 * Run from the 15-minute Meta auto-sync (throttled to every 6h while healthy,
 * every run while not).
 */

import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { appAccessToken, graphJson } from './graph-api';
import {
  getMetaPageAccessToken,
  setMetaPageAccessToken,
  getMetaUserAccessToken,
  setMetaUserAccessToken,
} from './token-store';
import { ensureMetaSyncSchema, getMetaSyncConfig } from './sync';
import {
  missingScopes,
  planTokenAction,
  tokenUsableUntil,
  TOKEN_RENEW_THRESHOLD_DAYS,
  type TokenInspection,
} from './reliability';
import { sendMetaAlert } from './alerts';

const BASE = 'https://graph.facebook.com';
const version = () => process.env.META_GRAPH_API_VERSION || 'v21.0';
const enc = encodeURIComponent;
const HEALTHY_RECHECK_MS = 6 * 3600 * 1000;

export class MetaConnectError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface TokenSummary {
  present: boolean;
  valid: boolean | null; // null = could not be checked (Meta unreachable)
  type: string | null;
  expiresAt: string | null; // null = never
  dataAccessExpiresAt: string | null;
  missingScopes: string[];
  error: string | null;
}

export interface MetaTokenHealth {
  checkedAt: string;
  ok: boolean;
  /** false when Meta could not be reached for some token - such a result is never cached. */
  complete: boolean;
  page: TokenSummary;
  user: TokenSummary;
  renewed: string[];
  problems: string[];
  warnings: string[];
  /** Latest date by which someone must click "Reconnect with Facebook", if any. */
  reconnectBy: string | null;
}

/** debug_token for any token. Returns null when Meta could not be asked (network, app credentials). */
export async function inspectToken(token: string): Promise<TokenInspection | null> {
  try {
    const res = await graphJson<{
      data?: {
        is_valid?: boolean; type?: string; app_id?: string; profile_id?: string; user_id?: string;
        expires_at?: number; data_access_expires_at?: number; scopes?: string[]; error?: { message?: string };
      };
    }>(`${BASE}/${version()}/debug_token?input_token=${enc(token)}&access_token=${enc(appAccessToken())}`);
    const d = res.data ?? {};
    const toDate = (s?: number) => (s && s > 0 ? new Date(s * 1000) : null);
    return {
      valid: !!d.is_valid,
      type: d.type ?? null,
      expiresAt: toDate(d.expires_at),
      dataAccessExpiresAt: toDate(d.data_access_expires_at),
      scopes: d.scopes ?? [],
      profileId: d.profile_id ?? d.user_id ?? null,
      appId: d.app_id ?? null,
      error: d.error?.message ?? null,
    };
  } catch (err) {
    console.warn('[Meta Tokens] debug_token failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Short- or long-lived user token -> fresh long-lived user token. */
async function exchangeUserToken(token: string): Promise<string> {
  const appId = process.env.META_APP_ID;
  const secret = process.env.META_APP_SECRET;
  if (!appId || !secret) throw new Error('META_APP_ID / META_APP_SECRET are not set');
  const res = await graphJson<{ access_token?: string }>(
    `${BASE}/${version()}/oauth/access_token?grant_type=fb_exchange_token&client_id=${enc(appId)}`
    + `&client_secret=${enc(secret)}&fb_exchange_token=${enc(token)}`,
  );
  if (!res.access_token) throw new Error('Meta did not return a long-lived token');
  return res.access_token;
}

/** Page token for pageId, derived from a user token of someone who manages the Page. */
async function derivePageToken(userToken: string, pageId: string): Promise<string> {
  const res = await graphJson<{ access_token?: string }>(
    `${BASE}/${version()}/${enc(pageId)}?fields=access_token&access_token=${enc(userToken)}`,
  );
  if (!res.access_token) {
    throw new Error(`This Facebook account cannot manage Page ${pageId} (no Page token returned). Use an account with full control of the Page.`);
  }
  return res.access_token;
}

function summarize(present: boolean, t: TokenInspection | null, requireScopes: boolean): TokenSummary {
  return {
    present,
    valid: present ? (t ? t.valid : null) : false,
    type: t?.type ?? null,
    expiresAt: t?.expiresAt?.toISOString() ?? null,
    dataAccessExpiresAt: t?.dataAccessExpiresAt?.toISOString() ?? null,
    missingScopes: requireScopes && t?.valid ? missingScopes(t.scopes) : [],
    error: t?.error ?? null,
  };
}

const fmtDate = (d: Date) => d.toISOString().slice(0, 10);

export async function readStoredTokenHealth(): Promise<MetaTokenHealth | null> {
  try {
    const [row] = await sequelize.query<{ token_health: string | null }>(
      `SELECT token_health FROM crm_meta_settings WHERE id = 1 LIMIT 1`,
      { type: QueryTypes.SELECT },
    );
    return row?.token_health ? (JSON.parse(row.token_health) as MetaTokenHealth) : null;
  } catch {
    return null;
  }
}

/**
 * Checks and, where possible, renews the Meta tokens. Cheap (2-4 Graph calls) and
 * never throws. With force=false a healthy result younger than 6h is reused.
 */
export async function checkMetaTokens(opts: { force?: boolean } = {}): Promise<MetaTokenHealth> {
  await ensureMetaSyncSchema();
  if (!opts.force) {
    const cached = await readStoredTokenHealth();
    if (cached?.ok && cached.complete !== false && Date.now() - new Date(cached.checkedAt).getTime() < HEALTHY_RECHECK_MS) return cached;
  }

  const now = new Date();
  const renewed: string[] = [];
  const problems: string[] = [];
  const warnings: string[] = [];
  const { pageId } = await getMetaSyncConfig();

  let pageToken: string | null = null;
  try { pageToken = await getMetaPageAccessToken(); } catch { pageToken = null; }
  let userToken = await getMetaUserAccessToken();
  let page = pageToken ? await inspectToken(pageToken) : null;
  let user = userToken ? await inspectToken(userToken) : null;

  const complete = !((pageToken && !page) || (userToken && !user));
  if (!complete) {
    warnings.push('Could not reach Meta to check the tokens; will retry on the next sync.');
  }

  // 1. Keep the long-lived user token fresh (only when it is about to expire).
  if (userToken && user && planTokenAction(user, now) === 'renew') {
    try {
      const fresh = await exchangeUserToken(userToken);
      const freshInfo = await inspectToken(fresh);
      if (freshInfo && tokenUsableUntil(freshInfo) > tokenUsableUntil(user)) {
        await setMetaUserAccessToken(fresh);
        userToken = fresh;
        user = freshInfo;
        renewed.push('Facebook login (user token)');
      }
    } catch (err) {
      warnings.push(`Could not extend the Facebook login: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. Replace the Page token when it is missing, invalid or about to stop working,
  //    but only with one that lasts longer than what we have.
  const pageNeedsWork = !pageToken || (page !== null && planTokenAction(page, now) !== 'ok');
  if (pageNeedsWork && userToken && user?.valid && pageId) {
    try {
      const candidate = await derivePageToken(userToken, pageId);
      const candidateInfo = await inspectToken(candidate);
      const current = page ? tokenUsableUntil(page) : -Infinity;
      if (candidateInfo?.valid && tokenUsableUntil(candidateInfo) > current) {
        await setMetaPageAccessToken(candidate);
        pageToken = candidate;
        page = candidateInfo;
        renewed.push('Page token');
      }
    } catch (err) {
      problems.push(`Could not refresh the Page token: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 3. What still needs a human.
  let reconnectBy: Date | null = null;
  if (!pageToken) {
    problems.push('No Page access token is configured, so new leads cannot be fetched from Meta.');
  } else if (page && !page.valid) {
    problems.push(`The Page access token is no longer valid${page.error ? ` (${page.error})` : ''}. New leads are queued and will be fetched once it is fixed.`);
  } else if (page) {
    const missing = missingScopes(page.scopes);
    if (missing.length) problems.push(`The Page token is missing permission(s): ${missing.join(', ')}.`);
    if (planTokenAction(page, now) === 'renew') {
      const until = tokenUsableUntil(page);
      reconnectBy = new Date(until);
      problems.push(`Meta access through the Page token ends on ${fmtDate(reconnectBy)} and cannot be extended automatically.`);
    }
  }
  if (userToken && user && !user.valid) {
    (problems.length ? problems : warnings).push(
      `The stored Facebook login is no longer valid${user.error ? ` (${user.error})` : ''}; automatic Page-token renewal is off until you reconnect.`,
    );
  }
  if (!userToken && page?.valid && Number.isFinite(tokenUsableUntil(page))) {
    warnings.push('No Facebook login is stored, so the Page token cannot be renewed automatically. Click "Reconnect with Facebook" once to enable renewal.');
  }

  const health: MetaTokenHealth = {
    checkedAt: now.toISOString(),
    ok: problems.length === 0,
    complete,
    page: summarize(!!pageToken, page, true),
    user: summarize(!!userToken, user, false),
    renewed,
    problems,
    warnings,
    reconnectBy: reconnectBy ? reconnectBy.toISOString() : null,
  };

  await sequelize.query(
    `UPDATE crm_meta_settings SET token_health = :h, token_checked_at = NOW() WHERE id = 1`,
    { replacements: { h: JSON.stringify(health) }, type: QueryTypes.UPDATE },
  ).catch((err) => console.error('[Meta Tokens] could not store health:', err));

  if (renewed.length) console.log(`[Meta Tokens] renewed: ${renewed.join(', ')}`);
  if (!health.ok) {
    await sendMetaAlert('token', 'Meta Lead Ads: Facebook connection needs attention', [
      ...problems,
      `Fix: open Meta Lead Ads > Settings and click "Reconnect with Facebook" (renews access for ~90 days), or use a Business Manager system-user token, which never expires.`,
      `Alerts start ${TOKEN_RENEW_THRESHOLD_DAYS} days before access ends.`,
    ]);
  }
  return health;
}

/**
 * "Reconnect with Facebook": takes the short-lived user token from the browser
 * login, stores a long-lived user token and a fresh Page token (both encrypted),
 * then re-runs the health check. Validates app, Page access and permissions first,
 * so a wrong login never replaces working tokens.
 */
export async function connectMetaWithUserToken(shortLivedToken: string): Promise<MetaTokenHealth> {
  await ensureMetaSyncSchema();
  const { pageId } = await getMetaSyncConfig();
  if (!pageId) throw new MetaConnectError('Set the Facebook Page ID in the settings below (or META_PAGE_ID) first.');

  const login = await inspectToken(shortLivedToken);
  if (!login) throw new MetaConnectError('Could not reach Meta to verify the login. Try again.', 502);
  if (!login.valid) throw new MetaConnectError('Facebook did not accept this login. Try again.');
  if (login.appId && login.appId !== process.env.META_APP_ID) {
    throw new MetaConnectError('This login belongs to a different Meta app.');
  }

  let longUser: string;
  let pageToken: string;
  try {
    longUser = await exchangeUserToken(shortLivedToken);
    pageToken = await derivePageToken(longUser, pageId);
  } catch (err) {
    throw new MetaConnectError(err instanceof Error ? err.message : String(err), 502);
  }

  const pageInfo = await inspectToken(pageToken);
  if (!pageInfo?.valid) throw new MetaConnectError('Meta returned a Page token that does not validate. Try again.', 502);
  const missing = missingScopes(pageInfo.scopes);
  if (missing.length) {
    throw new MetaConnectError(`Facebook did not grant: ${missing.join(', ')}. Click Reconnect again and allow every permission.`);
  }

  await setMetaUserAccessToken(longUser);
  await setMetaPageAccessToken(pageToken);
  // A successful reconnect clears the alert throttle so a new problem is reported promptly.
  await sequelize.query(`UPDATE crm_meta_settings SET token_alerted_at = NULL WHERE id = 1`).catch(() => {});
  return checkMetaTokens({ force: true });
}
