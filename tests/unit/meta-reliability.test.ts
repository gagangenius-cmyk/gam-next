import { describe, it, expect } from 'vitest';
import {
  MAX_EVENT_ATTEMPTS,
  MAX_BACKFILL_HOURS,
  MIN_BACKFILL_HOURS,
  computeBackfillHours,
  eventRetryDelaySeconds,
  isCharsetError,
  isTokenError,
  missingScopes,
  parseReferenceError,
  toLatin1Safe,
  planTokenAction,
  tokenUsableUntil,
} from '@/lib/meta/reliability';

const NOW = new Date('2026-12-07T10:00:00Z');
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

describe('eventRetryDelaySeconds', () => {
  it('backs off with each failed attempt', () => {
    const delays = Array.from({ length: MAX_EVENT_ATTEMPTS - 1 }, (_, i) => eventRetryDelaySeconds(i + 1)!);
    expect(delays[0]).toBe(60);
    for (let i = 1; i < delays.length; i++) expect(delays[i]).toBeGreaterThan(delays[i - 1]);
  });

  it('gives up once every attempt is used', () => {
    expect(eventRetryDelaySeconds(MAX_EVENT_ATTEMPTS)).toBeNull();
    expect(eventRetryDelaySeconds(MAX_EVENT_ATTEMPTS + 3)).toBeNull();
  });

  it('keeps a lead retrying for more than a day before giving up', () => {
    let total = 0;
    for (let a = 1; a < MAX_EVENT_ATTEMPTS; a++) total += eventRetryDelaySeconds(a)!;
    expect(total).toBeGreaterThan(24 * 3600);
  });
});

describe('computeBackfillHours', () => {
  it('uses the 48h minimum on first run or after a recent run', () => {
    expect(computeBackfillHours(null, NOW)).toBe(MIN_BACKFILL_HOURS);
    expect(computeBackfillHours(new Date(NOW.getTime() - 15 * 60_000), NOW)).toBe(MIN_BACKFILL_HOURS);
  });

  it('covers the whole gap after an outage, with overlap', () => {
    expect(computeBackfillHours(days(-5), NOW)).toBe(5 * 24 + 2);
  });

  it('never asks for more than Meta keeps (90 days)', () => {
    expect(computeBackfillHours(days(-400), NOW)).toBe(MAX_BACKFILL_HOURS);
  });

  it('treats an unparseable date like no previous run', () => {
    expect(computeBackfillHours(new Date('nope'), NOW)).toBe(MIN_BACKFILL_HOURS);
  });
});

describe('planTokenAction', () => {
  it('flags invalid tokens', () => {
    expect(planTokenAction({ valid: false, expiresAt: null, dataAccessExpiresAt: null }, NOW)).toBe('invalid');
  });

  it('is happy with never-expiring tokens', () => {
    expect(planTokenAction({ valid: true, expiresAt: null, dataAccessExpiresAt: null }, NOW)).toBe('ok');
  });

  it('renews within 14 days of expiry or data-access expiry, not before', () => {
    expect(planTokenAction({ valid: true, expiresAt: days(10), dataAccessExpiresAt: null }, NOW)).toBe('renew');
    expect(planTokenAction({ valid: true, expiresAt: null, dataAccessExpiresAt: days(13) }, NOW)).toBe('renew');
    expect(planTokenAction({ valid: true, expiresAt: days(40), dataAccessExpiresAt: days(80) }, NOW)).toBe('ok');
  });
});

describe('tokenUsableUntil', () => {
  it('is the earlier of expiry and data-access expiry', () => {
    expect(tokenUsableUntil({ valid: true, expiresAt: days(60), dataAccessExpiresAt: days(20) })).toBe(days(20).getTime());
  });
  it('ranks never-expiring above expiring, and invalid below everything', () => {
    const never = tokenUsableUntil({ valid: true, expiresAt: null, dataAccessExpiresAt: null });
    const soon = tokenUsableUntil({ valid: true, expiresAt: days(1), dataAccessExpiresAt: null });
    const dead = tokenUsableUntil({ valid: false, expiresAt: null, dataAccessExpiresAt: null });
    expect(never).toBeGreaterThan(soon);
    expect(soon).toBeGreaterThan(dead);
  });
});

describe('missingScopes', () => {
  it('lists the lead-ads permissions a token lacks', () => {
    expect(missingScopes(['pages_show_list', 'ads_read', 'pages_read_engagement'])).toEqual([
      'leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata',
    ]);
    expect(missingScopes(['leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata', 'pages_read_engagement', 'pages_show_list'])).toEqual([]);
  });
});

describe('toLatin1Safe / isCharsetError', () => {
  it('keeps Latin-1 text (accents included) unchanged', () => {
    expect(toLatin1Safe('José Müller, Montréal')).toBe('José Müller, Montréal');
  });
  it('turns typographic punctuation into ASCII', () => {
    expect(toLatin1Safe('Canada – PR “Express” it’s…')).toBe('Canada - PR "Express" it\'s...');
  });
  it('drops characters latin1 cannot hold without leaving junk', () => {
    expect(toLatin1Safe('아산')).toBe('');
    expect(toLatin1Safe('Ahmed محمد Khan 🙂')).toBe('Ahmed Khan');
  });
  it('recognises MySQL charset failures only', () => {
    expect(isCharsetError('Conversion from collation utf8mb4_unicode_ci into latin1_swedish_ci impossible for parameter')).toBe(true);
    expect(isCharsetError("Incorrect string value: '\\xF0\\x9F\\x99\\x82' for column 'fname'")).toBe(true);
    expect(isCharsetError('Missing required lead fields')).toBe(false);
    expect(isCharsetError(null)).toBe(false);
  });
});

describe('parseReferenceError', () => {
  it('maps CRM picklist rejections to the payload field to drop', () => {
    expect(parseReferenceError('No matching country interest found for "yes_"'))
      .toEqual({ payloadKey: 'DestinationCountry', label: 'Destination (unmatched)', value: 'yes_' });
    expect(parseReferenceError('No matching market source found for "Tiktok"'))
      .toEqual({ payloadKey: 'LeadSource', label: 'Lead source (unmatched)', value: 'Tiktok' });
  });
  it('ignores other errors (service interest never blocks a lead)', () => {
    expect(parseReferenceError('No matching service interest found for "x"')).toBeNull();
    expect(parseReferenceError('Missing required lead fields')).toBeNull();
  });
});

describe('isTokenError', () => {
  it('recognises expired / invalidated / malformed tokens', () => {
    expect(isTokenError(400, '{"error":{"message":"Error validating access token: Session has expired","type":"OAuthException","code":190}}')).toBe(true);
    expect(isTokenError(400, '{"error":{"message":"Malformed access token","type":"OAuthException","code":190}}')).toBe(true);
  });
  it('does not treat permission or rate-limit errors as a bad token', () => {
    expect(isTokenError(400, '{"error":{"message":"(#200) Requires ads_read","type":"OAuthException","code":200}}')).toBe(false);
    expect(isTokenError(400, '{"error":{"message":"(#17) User request limit reached","code":17}}')).toBe(false);
    expect(isTokenError(500, '{"error":{"code":190}}')).toBe(false);
  });
});
