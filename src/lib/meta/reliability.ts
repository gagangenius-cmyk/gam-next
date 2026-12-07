/**
 * Pure decision helpers for the Meta Lead Ads pipeline: retry backoff, backfill
 * window and token-renewal planning. No DB or network here, so every rule that
 * decides "retry / renew / alert" is unit-tested (tests/unit/meta-reliability.test.ts).
 */

/** How many times one webhook event is processed before it is given up on. */
export const MAX_EVENT_ATTEMPTS = 8;

// Delay after attempt N fails (index = attempts already made - 1). Spans ~40 hours,
// so a lead survives an expired token or a DB outage for that long and still lands
// once the cause is fixed. Meta keeps lead data for 90 days, and the backfill covers
// anything that outlives this schedule.
// One entry per retry (MAX_EVENT_ATTEMPTS - 1 of them); total ~40 hours.
const EVENT_RETRY_DELAYS_SECONDS = [60, 5 * 60, 15 * 60, 60 * 60, 3 * 3600, 12 * 3600, 24 * 3600];

/** Seconds to wait before the next attempt, or null when attempts are exhausted. */
export function eventRetryDelaySeconds(attemptsMade: number): number | null {
  if (attemptsMade >= MAX_EVENT_ATTEMPTS) return null;
  const idx = Math.max(0, attemptsMade - 1);
  return EVENT_RETRY_DELAYS_SECONDS[Math.min(idx, EVENT_RETRY_DELAYS_SECONDS.length - 1)];
}

/** Meta keeps leads retrievable for 90 days; never ask for more. */
export const MAX_BACKFILL_HOURS = 90 * 24;
export const MIN_BACKFILL_HOURS = 48;

/**
 * Backfill window: everything since the last backfill that completed cleanly (plus
 * a 2h overlap), at least 48h and at most Meta's 90-day retention. After an outage
 * or a dead token the next successful run therefore reaches back over the whole gap
 * instead of only the last 48 hours.
 */
export function computeBackfillHours(lastOkAt: Date | null, now: Date = new Date()): number {
  if (!lastOkAt || Number.isNaN(lastOkAt.getTime())) return MIN_BACKFILL_HOURS;
  const gapHours = Math.ceil((now.getTime() - lastOkAt.getTime()) / 3_600_000) + 2;
  return Math.min(MAX_BACKFILL_HOURS, Math.max(MIN_BACKFILL_HOURS, gapHours));
}

/** Renew (or warn) when a token has fewer than this many days left. */
export const TOKEN_RENEW_THRESHOLD_DAYS = 14;

export interface TokenInspection {
  valid: boolean;
  type: string | null;
  expiresAt: Date | null; // null = never expires
  dataAccessExpiresAt: Date | null;
  scopes: string[];
  profileId: string | null;
  appId: string | null;
  error: string | null;
}

/**
 * Earliest moment a token stops working (its own expiry or its data-access expiry);
 * Infinity when it never expires. Used to decide whether a freshly derived token is
 * actually better than the one already stored.
 */
export function tokenUsableUntil(t: Pick<TokenInspection, 'valid' | 'expiresAt' | 'dataAccessExpiresAt'>): number {
  if (!t.valid) return -Infinity;
  const times = [t.expiresAt, t.dataAccessExpiresAt].filter((d): d is Date => d !== null).map((d) => d.getTime());
  return times.length ? Math.min(...times) : Infinity;
}

export type TokenPlan = 'ok' | 'renew' | 'invalid';

/**
 * 'invalid' - unusable now; 'renew' - works, but its expiry or its data-access
 * expiry falls within the threshold; 'ok' - nothing to do.
 */
export function planTokenAction(
  t: Pick<TokenInspection, 'valid' | 'expiresAt' | 'dataAccessExpiresAt'>,
  now: Date = new Date(),
  thresholdDays: number = TOKEN_RENEW_THRESHOLD_DAYS,
): TokenPlan {
  if (!t.valid) return 'invalid';
  const limit = now.getTime() + thresholdDays * 86_400_000;
  const soon = (d: Date | null) => d !== null && d.getTime() <= limit;
  return soon(t.expiresAt) || soon(t.dataAccessExpiresAt) ? 'renew' : 'ok';
}

/** Permissions the Page token needs for lead ads (reading leads + keeping the webhook subscribed). */
export const REQUIRED_PAGE_SCOPES = [
  'leads_retrieval',
  'pages_manage_ads',
  'pages_manage_metadata',
  'pages_read_engagement',
  'pages_show_list',
];

export function missingScopes(granted: string[], required: string[] = REQUIRED_PAGE_SCOPES): string[] {
  const have = new Set(granted);
  return required.filter((s) => !have.has(s));
}

const REFERENCE_FIELDS: Record<string, { payloadKey: string; label: string }> = {
  'country interest': { payloadKey: 'DestinationCountry', label: 'Destination (unmatched)' },
  'market source': { payloadKey: 'LeadSource', label: 'Lead source (unmatched)' },
};

/**
 * The CRM refused a picklist value it does not know ("No matching country interest
 * found for "yes_""). Returns which payload field to drop and how to label the
 * original answer when it is kept in AdditionalInfo instead.
 */
export function parseReferenceError(message: string | null | undefined): { payloadKey: string; label: string; value: string } | null {
  const m = /No matching (country interest|market source) found for "([\s\S]*)"/.exec(message ?? '');
  if (!m) return null;
  return { ...REFERENCE_FIELDS[m[1]], value: m[2] };
}

/** MySQL rejected text the latin1 CRM columns cannot hold (non-Latin names, emoji, typographic punctuation). */
export function isCharsetError(message: string | null | undefined): boolean {
  return /collation|Incorrect string value|character set/i.test(message ?? '');
}

const LATIN1_REPLACEMENTS: Record<string, string> = {
  '–': '-', '—': '-', '−': '-', '‘': "'", '’': "'", '‚': "'",
  '“': '"', '”': '"', '„': '"', '…': '...', '•': '*', '™': '(TM)',
  '€': 'EUR', ' ': ' ', '​': '', '‌': '', '‍': '', '﻿': '',
};

/**
 * Latin1-safe copy of a string: typographic punctuation becomes its ASCII form,
 * anything else outside latin1 is dropped (runs collapse to one space). Used only
 * as a fallback so a lead with e.g. a Korean or Arabic name is still created; the
 * untouched original is kept in crm_meta_leads.
 */
export function toLatin1Safe(value: string): string {
  let out = '';
  for (const ch of value.normalize('NFC')) {
    if (ch.charCodeAt(0) <= 0xff && ch.length === 1) out += ch;
    else if (ch in LATIN1_REPLACEMENTS) out += LATIN1_REPLACEMENTS[ch];
    else out += ' ';
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

/** True when a Graph API error body means the token itself is bad (expired/revoked/malformed). */
export function isTokenError(status: number, body: string): boolean {
  if (status !== 400 && status !== 401 && status !== 403) return false;
  return /"code"\s*:\s*(190|102|463|467)\b/.test(body) || (/OAuthException/.test(body) && /access token/i.test(body));
}
