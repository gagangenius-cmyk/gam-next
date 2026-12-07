import { QueryTypes } from 'sequelize';
import type { CrmPayload, DeliveryResult } from './types';
import { ingestWebToLead } from '@/lib/webToLeadsIngest';
import { sequelize } from '@/lib/sequelize';
import { isCharsetError, parseReferenceError, toLatin1Safe } from './reliability';

// Forms without a name question (email + phone + screening only) would be rejected
// with 'Missing required lead fields'. Applied at delivery time, not only when the
// payload is built, so already-stored payloads that are retried get a name too.
function withName(payload: CrmPayload): CrmPayload {
  if (String(payload.lastName ?? '').trim()) return payload;
  const local = String(payload.email ?? '').split('@')[0].replace(/[._-]+/g, ' ').trim();
  return { ...payload, lastName: local || String(payload.phone ?? '').trim() || 'Meta Lead' };
}

async function ingest(payload: CrmPayload): Promise<DeliveryResult> {
  try {
    const result = await ingestWebToLead(payload as unknown as Record<string, unknown>);
    return {
      success: result.success,
      status: result.status,
      body: JSON.stringify(result).slice(0, 2000),
      error: result.success ? null : (result.error || `Ingest failed with status ${result.status}`),
    };
  } catch (err) {
    return { success: false, status: null, body: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** CRM lead already created for this Meta lead id (indexed column), if any. */
async function findExistingCrmLead(metaLeadId: string): Promise<number | null> {
  const [row] = await sequelize.query<{ id: number }>(
    `SELECT id FROM crm_forum_leads WHERE meta_leadgen_id = :id LIMIT 1`,
    { replacements: { id: metaLeadId }, type: QueryTypes.SELECT },
  );
  return row ? Number(row.id) : null;
}

/** Exponential backoff delay in seconds for each retry attempt (0-indexed) */
const RETRY_DELAYS_SECONDS = [
  5 * 60,       // Retry 1: 5 min
  15 * 60,      // Retry 2: 15 min
  60 * 60,      // Retry 3: 1 hour
  6 * 60 * 60,  // Retry 4: 6 hours
  24 * 60 * 60, // Retry 5: 24 hours
];

export const MAX_RETRY_COUNT = RETRY_DELAYS_SECONDS.length;

/** Returns the next retry datetime ISO string, or null if max retries exceeded */
export function nextRetryAt(retryCount: number): string | null {
  const delay = RETRY_DELAYS_SECONDS[retryCount];
  if (delay === undefined) return null;
  return new Date(Date.now() + delay * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Creates the lead directly in this CRM's own database — this app *is* the
 * CRM the leads are destined for (confirmed: cmgone.org/api/web-to-leads is
 * this same codebase), so there's no reason to round-trip the payload out
 * over HTTP to its own public URL. That hop only added a network failure
 * mode (DNS/TLS/outbound firewall) with no benefit.
 *
 * Still returns the same DeliveryResult shape processor.ts already expects
 * (success/status/body/error), so the delivery-tracking, retry-scheduling,
 * and admin logs/stats built around crm_meta_lead_deliveries need no changes.
 * Never throws — errors are captured.
 */
export async function deliverToCrm(payload: CrmPayload): Promise<DeliveryResult> {
  try {
    // Idempotent: a retry after a delivery that actually succeeded (but whose status
    // update was lost) must not create a second CRM lead for the same Meta lead.
    const metaLeadId = String((payload as unknown as Record<string, unknown>).MetaLeadId ?? '').trim();
    if (metaLeadId) {
      const existingId = await findExistingCrmLead(metaLeadId);
      if (existingId) {
        return {
          success: true,
          status: 200,
          body: JSON.stringify({ success: true, leadId: existingId, alreadyExisted: true }),
          error: null,
        };
      }
    }

    let result = await ingest(withName(payload));

    // An answer the CRM has no picklist entry for (a wrongly mapped question, a new
    // country) must not block the lead: drop that field, keep the answer in
    // AdditionalInfo, retry. At most once per field (country, then source).
    for (let i = 0; i < 2 && !result.success; i++) {
      const ref = parseReferenceError(result.error);
      const fields = payload as unknown as Record<string, unknown>;
      if (!ref || !(ref.payloadKey in fields)) break;
      const { [ref.payloadKey]: _dropped, ...rest } = fields;
      void _dropped;
      const note = `${ref.label}: ${ref.value}`;
      payload = { ...rest, AdditionalInfo: [rest.AdditionalInfo, note].filter(Boolean).join(' | ') } as unknown as CrmPayload;
      result = await ingest(withName(payload));
    }

    // crm_forum_leads was converted to utf8mb4 on 2026-12-08, so any name now
    // stores as-is. Safety net kept for a rejected charset (e.g. a restored
    // latin1 backup): store a latin1-safe copy so the lead is never lost; the
    // original stays in crm_meta_leads.
    if (!result.success && isCharsetError(result.error)) {
      const safe = Object.fromEntries(
        Object.entries(payload as unknown as Record<string, unknown>)
          .map(([k, v]) => [k, typeof v === 'string' ? toLatin1Safe(v) : v]),
      ) as unknown as CrmPayload;
      const retry = await ingest(withName(safe));
      result = retry.success
        ? { ...retry, body: JSON.stringify({ ...JSON.parse(retry.body || '{}'), latin1Fallback: true }).slice(0, 2000) }
        : retry;
    }
    return result;
  } catch (err) {
    return {
      success: false,
      status: null,
      body: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Sends a test CRM delivery using a sample payload.
 * Only called from the admin test endpoint — never in production lead flow.
 */
export async function testCrmDelivery(): Promise<DeliveryResult> {
  const samplePayload: CrmPayload = {
    lastName: 'Test Lead - Meta Integration',
    email: 'test-meta@example.com',
    phone: '+971500000000',
    AgeRange: '25-34',
    ImmigrationType: 'Student Visa',
    Branch: 'Test',
    ResidentCountry: 'UAE',
    UTMSource: 'Facebook Lead Ads',
    Education: 'Bachelor',
    DestinationCountry: 'Canada',
    LeadSource: 'Meta (Facebook/Instagram)',
    roundrobin: 'rules',
  };
  return deliverToCrm(samplePayload);
}
