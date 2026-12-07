/**
 * Core lead processing pipeline.
 * Called after a webhook event is stored; runs asynchronously.
 *
 * Flow:
 *  1. Load webhook event from DB
 *  2. Fetch full lead from Meta Graph API
 *  3. Upsert into crm_meta_leads (dedup on meta_lead_id)
 *  4. Load active field mappings
 *  5. Build CRM payload
 *  6. Store delivery record (status=pending)
 *  7. Attempt CRM delivery
 *  8. Update delivery + event status
 */

import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { fetchLeadFromMeta, fetchFormName } from './graph-api';
import { parseFieldData, buildCrmPayload } from './mapping-engine';
import { deliverToCrm, nextRetryAt } from './crm-delivery';
import { ensureFormSynced, ensureMetaSyncSchema } from './sync';
import { MAX_EVENT_ATTEMPTS, eventRetryDelaySeconds } from './reliability';
import { checkPipelineAlerts } from './alerts';
import type { MetaLeadMapping, MetaLeadParsed } from './types';

// Leads are inserted directly into this CRM's own database (see
// src/lib/meta/crm-delivery.ts) rather than delivered over HTTP — this label
// is kept only for the crm_meta_lead_deliveries audit column.
const CRM_ENDPOINT = 'direct-db-insert';

async function getActiveSettings() {
  const [row] = await sequelize.query<{
    is_enabled: number;
    default_branch: string | null;
  }>(
    `SELECT is_enabled, default_branch FROM crm_meta_settings WHERE id = 1 LIMIT 1`,
    { type: QueryTypes.SELECT }
  );
  return row ?? { is_enabled: 0, default_branch: null };
}

async function getActiveMappings(): Promise<MetaLeadMapping[]> {
  return sequelize.query<MetaLeadMapping>(
    `SELECT id, scope_type, campaign_id, form_id, meta_field_key, crm_field_key,
            fallback_value, transform_type, is_enabled, sort_order
     FROM crm_meta_lead_mappings
     WHERE is_enabled = 1
     ORDER BY sort_order ASC, id ASC`,
    { type: QueryTypes.SELECT }
  );
}

const affected = (res: unknown) => Number((res as [{ affectedRows?: number }])?.[0]?.affectedRows || 0);

/**
 * Atomically takes ownership of an event. Only one worker (webhook `after()`,
 * recovery sweeper, backfill) can win, so a lead is never processed twice in
 * parallel. Claimable: a fresh/released 'pending' event, or a 'failed' one
 * whose backoff has elapsed and that still has attempts left.
 */
async function claimEvent(eventId: number): Promise<boolean> {
  const res = await sequelize.query(
    `UPDATE crm_meta_webhook_events
     SET processing_status = 'processing', processing_started_at = NOW(), attempts = attempts + 1
     WHERE id = :id AND (
       (processing_status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW()))
       OR (processing_status = 'failed' AND attempts < :max AND next_attempt_at IS NOT NULL AND next_attempt_at <= NOW())
     )`,
    { replacements: { id: eventId, max: MAX_EVENT_ATTEMPTS } },
  );
  return affected(res) === 1;
}

async function markEventProcessed(eventId: number, note?: string) {
  await sequelize.query(
    `UPDATE crm_meta_webhook_events
     SET processing_status = 'processed', processed_at = NOW(), next_attempt_at = NULL, error_message = :note
     WHERE id = :id`,
    { replacements: { note: note ?? null, id: eventId }, type: QueryTypes.UPDATE },
  );
}

/** Failed attempt: schedule the next one with backoff, or give up after MAX_EVENT_ATTEMPTS. */
async function markEventFailed(eventId: number, error: string) {
  const [row] = await sequelize.query<{ attempts: number }>(
    `SELECT attempts FROM crm_meta_webhook_events WHERE id = :id`,
    { replacements: { id: eventId }, type: QueryTypes.SELECT },
  );
  const attempts = Number(row?.attempts || 0);
  const delay = eventRetryDelaySeconds(attempts);
  const message = delay === null
    ? `Gave up after ${attempts} attempts: ${error}`
    : `Attempt ${attempts}/${MAX_EVENT_ATTEMPTS} failed, retrying in ${Math.round(delay / 60)} min: ${error}`;
  await sequelize.query(
    `UPDATE crm_meta_webhook_events
     SET processing_status = 'failed', processed_at = NOW(), error_message = LEFT(:error, 2000),
         next_attempt_at = ${delay === null ? 'NULL' : 'DATE_ADD(NOW(), INTERVAL :delay SECOND)'}
     WHERE id = :id`,
    { replacements: { error: message, delay: delay ?? 0, id: eventId }, type: QueryTypes.UPDATE },
  );
}

/** Put the event back in the queue without spending an attempt (e.g. integration switched off). */
async function releaseEvent(eventId: number, waitSeconds: number, reason: string) {
  await sequelize.query(
    `UPDATE crm_meta_webhook_events
     SET processing_status = 'pending', attempts = IF(attempts > 0, attempts - 1, 0),
         next_attempt_at = DATE_ADD(NOW(), INTERVAL :wait SECOND), error_message = :reason
     WHERE id = :id`,
    { replacements: { wait: waitSeconds, reason, id: eventId }, type: QueryTypes.UPDATE },
  );
}

/**
 * Processes a single webhook event identified by its DB row id.
 * Called from the webhook's after() hook, the recovery sweeper and the backfill.
 * Never throws; a failure is recorded on the event and retried with backoff.
 */
export async function processWebhookEvent(eventId: number): Promise<void> {
  let leadgenId: string | null = null;
  let claimed = false;

  try {
    await ensureMetaSyncSchema();
    if (!(await claimEvent(eventId))) return; // processed, in flight elsewhere, or not due yet
    claimed = true;

    const [event] = await sequelize.query<{
      id: number;
      leadgen_id: string;
      campaign_id: string | null;
      adset_id: string | null;
      ad_id: string | null;
    }>(
      `SELECT id, leadgen_id, campaign_id, adset_id, ad_id
       FROM crm_meta_webhook_events WHERE id = :id LIMIT 1`,
      { replacements: { id: eventId }, type: QueryTypes.SELECT }
    );
    if (!event) return;

    leadgenId = event.leadgen_id;

    // Integration switched off: keep the lead queued instead of dropping it. It is
    // picked up by the sweeper within 30 minutes of the switch being turned back on.
    const settingsGate = await getActiveSettings();
    if (!settingsGate.is_enabled) {
      await releaseEvent(eventId, 30 * 60, 'Waiting: Meta Lead Ads integration is disabled in settings');
      return;
    }

    // Already stored AND handed to CRM delivery: nothing to do. A stored lead with no
    // delivery row (process stopped between the two inserts) falls through and is delivered.
    const [existing] = await sequelize.query<{ id: number; deliveries: number }>(
      `SELECT l.id, (SELECT COUNT(*) FROM crm_meta_lead_deliveries d WHERE d.meta_lead_id = l.id) AS deliveries
       FROM crm_meta_leads l WHERE l.meta_lead_id = :leadgenId LIMIT 1`,
      { replacements: { leadgenId }, type: QueryTypes.SELECT }
    );
    if (existing && Number(existing.deliveries) > 0) {
      await markEventProcessed(eventId, 'Duplicate: lead already stored and delivered');
      return;
    }

    // Fetch full lead from Meta
    const rawLead = await fetchLeadFromMeta(leadgenId);
    const fields = parseFieldData(rawLead.field_data ?? []);

    // Resolve names
    const firstName = fields['first_name'] ?? '';
    const lastName  = fields['last_name'] ?? '';
    const joinedName = [firstName, lastName].filter(Boolean).join(' ');
    const fullName  = (fields['full_name'] ?? joinedName) || null;

    // A brand-new form is discovered and auto-mapped here, before the payload
    // is built, so its questions are mapped from the very first lead.
    const formName = rawLead.form_id
      ? (await ensureFormSynced(rawLead.form_id, rawLead.page_id ?? null, Object.keys(fields))) ?? (await fetchFormName(rawLead.form_id))
      : null;

    // Campaign name: from the lead itself, else the synced campaign cache.
    const campaignId = rawLead.campaign_id ?? event.campaign_id ?? null;
    let campaignName = rawLead.campaign_name ?? null;
    if (!campaignName && campaignId) {
      const [cached] = await sequelize.query<{ campaign_name: string | null }>(
        `SELECT campaign_name FROM crm_meta_campaign_cache WHERE campaign_id = :id LIMIT 1`,
        { replacements: { id: campaignId }, type: QueryTypes.SELECT },
      );
      campaignName = cached?.campaign_name ?? null;
    }
    if (campaignId && campaignName) {
      // New campaign seen on a lead before the next campaign sync - record it now.
      await sequelize.query(
        `INSERT INTO crm_meta_campaign_cache (campaign_id, campaign_name, last_synced_at)
         VALUES (:id, :name, NOW())
         ON DUPLICATE KEY UPDATE campaign_name = COALESCE(campaign_name, VALUES(campaign_name))`,
        { replacements: { id: campaignId, name: campaignName }, type: QueryTypes.INSERT },
      ).catch(() => {});
    }

    const parsed: MetaLeadParsed = {
      metaLeadId: rawLead.id,
      fullName,
      email: fields['email'] ?? null,
      phone: fields['phone_number'] ?? null,
      pageId: rawLead.page_id ?? null,
      formId: rawLead.form_id ?? null,
      formName,
      campaignId,
      campaignName,
      adsetId: rawLead.adset_id ?? event.adset_id ?? null,
      adsetName: rawLead.adset_name ?? null,
      adId: rawLead.ad_id ?? event.ad_id ?? null,
      adName: rawLead.ad_name ?? null,
      metaCreatedTime: rawLead.created_time ?? null,
      rawLeadData: rawLead,
      fields,
    };

    const mappings = await getActiveMappings();
    const crmPayload = buildCrmPayload(parsed, mappings, settingsGate.default_branch);

    // Upsert meta lead
    await sequelize.query(
      `INSERT INTO crm_meta_leads
         (meta_lead_id, webhook_event_id, page_id, form_id, form_name,
          campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
          full_name, email, phone,
          raw_lead_data, normalized_lead_data, meta_created_time)
       VALUES
         (:metaLeadId, :eventId, :pageId, :formId, :formName,
          :campaignId, :campaignName, :adsetId, :adsetName, :adId, :adName,
          :fullName, :email, :phone,
          :rawLeadData, :normalizedLeadData, :metaCreatedTime)
       ON DUPLICATE KEY UPDATE
         normalized_lead_data = VALUES(normalized_lead_data),
         updated_at = NOW()`,
      {
        replacements: {
          metaLeadId: parsed.metaLeadId,
          eventId,
          pageId: parsed.pageId,
          formId: parsed.formId,
          formName: parsed.formName,
          campaignId: parsed.campaignId,
          campaignName: parsed.campaignName,
          adsetId: parsed.adsetId,
          adsetName: parsed.adsetName,
          adId: parsed.adId,
          adName: parsed.adName,
          fullName: parsed.fullName,
          email: parsed.email,
          phone: parsed.phone,
          rawLeadData: JSON.stringify(rawLead),
          normalizedLeadData: JSON.stringify(crmPayload),
          metaCreatedTime: parsed.metaCreatedTime && !Number.isNaN(new Date(parsed.metaCreatedTime).getTime()) ? new Date(parsed.metaCreatedTime).toISOString().slice(0, 19).replace('T', ' ') : null,
        },
        type: QueryTypes.INSERT,
      }
    );

    // Get the inserted/existing meta_lead id
    const [metaLead] = await sequelize.query<{ id: number }>(
      `SELECT id FROM crm_meta_leads WHERE meta_lead_id = :metaLeadId LIMIT 1`,
      { replacements: { metaLeadId: parsed.metaLeadId }, type: QueryTypes.SELECT }
    );

    if (!metaLead) {
      throw new Error('Failed to retrieve meta_lead row after insert');
    }

    // Another worker may have created the delivery between our checks: never deliver twice.
    const [priorDelivery] = await sequelize.query<{ id: number }>(
      `SELECT id FROM crm_meta_lead_deliveries WHERE meta_lead_id = :id LIMIT 1`,
      { replacements: { id: metaLead.id }, type: QueryTypes.SELECT },
    );
    if (priorDelivery) {
      await markEventProcessed(eventId, 'Duplicate: delivery already exists');
      return;
    }

    // Create delivery record
    const [deliveryId] = await sequelize.query(
      `INSERT INTO crm_meta_lead_deliveries
         (meta_lead_id, crm_endpoint, request_payload, status)
       VALUES (:metaLeadId, :endpoint, :payload, 'pending')`,
      {
        replacements: {
          metaLeadId: metaLead.id,
          endpoint: CRM_ENDPOINT,
          payload: JSON.stringify(crmPayload),
        },
        type: QueryTypes.INSERT,
      }
    ) as unknown as [number, number];

    // Attempt CRM delivery
    const result = await deliverToCrm(crmPayload);

    if (result.success) {
      await sequelize.query(
        `UPDATE crm_meta_lead_deliveries
         SET status = 'delivered', response_status = :status, response_body = :body,
             delivered_at = NOW(), updated_at = NOW()
         WHERE id = :id`,
        {
          replacements: { status: result.status, body: result.body, id: deliveryId },
          type: QueryTypes.UPDATE,
        }
      );
    } else {
      const retryAt = nextRetryAt(0); // first retry
      await sequelize.query(
        `UPDATE crm_meta_lead_deliveries
         SET status = :status, response_status = :respStatus, response_body = :body,
             last_error = :error, retry_count = 0, next_retry_at = :retryAt, updated_at = NOW()
         WHERE id = :id`,
        {
          replacements: {
            status: retryAt ? 'retry_scheduled' : 'failed',
            respStatus: result.status,
            body: result.body,
            error: result.error,
            retryAt,
            id: deliveryId,
          },
          type: QueryTypes.UPDATE,
        }
      );
    }

    // The lead is stored and its delivery is tracked (delivered, or retried by
    // retryFailedDeliveries): the event's own job is done either way.
    await markEventProcessed(eventId);

    // Update settings.last_webhook_at
    await sequelize.query(
      `UPDATE crm_meta_settings SET last_webhook_at = NOW() WHERE id = 1`,
      { type: QueryTypes.UPDATE }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Meta Processor] Failed to process event ${eventId} (leadgen: ${leadgenId}):`, msg);
    // Never touch an event we did not claim (another worker may own it); an unclaimed
    // pending event is simply picked up again by the recovery sweep.
    if (!claimed) return;
    await markEventFailed(eventId, msg).catch((e) =>
      console.error(`[Meta Processor] Could not record failure for event ${eventId}:`, e),
    );
  }
}

export interface PipelineRecovery {
  stalledEvents: number;
  stalledDeliveries: number;
  requeuedUndelivered: number;
  processed: number;
}

/**
 * Safety net, run every 5 minutes by the retry cron. Repairs every way a lead can
 * get stuck between "Meta told us" and "lead is in the CRM":
 *  1. event left in 'processing' (function killed mid-run)  -> retried now
 *  2. delivery left in 'pending'/'processing'                -> retry scheduled now
 *  3. lead stored but no delivery row ever created           -> event re-queued
 *  4. events due: never processed (webhook after() did not run) or failed with
 *     backoff elapsed                                        -> processed now
 * Then raises an admin alert if anything has been given up on.
 */
export async function recoverMetaPipeline(opts: { timeBudgetMs?: number; batch?: number } = {}): Promise<PipelineRecovery> {
  await ensureMetaSyncSchema();
  const startedAt = Date.now();
  const budget = opts.timeBudgetMs ?? 45_000;

  const stalledEvents = affected(await sequelize.query(
    `UPDATE crm_meta_webhook_events
     SET processing_status = 'failed', next_attempt_at = NOW(),
         error_message = LEFT(CONCAT('Processing stopped mid-run; retrying. ', COALESCE(error_message, '')), 2000)
     WHERE processing_status = 'processing'
       AND COALESCE(processing_started_at, received_at) < NOW() - INTERVAL 10 MINUTE`,
  ));

  const stalledDeliveries = affected(await sequelize.query(
    `UPDATE crm_meta_lead_deliveries
     SET status = 'retry_scheduled', next_retry_at = NOW(),
         last_error = LEFT(CONCAT('Delivery stopped mid-run; retrying. ', COALESCE(last_error, '')), 2000)
     WHERE status IN ('pending', 'processing') AND updated_at < NOW() - INTERVAL 15 MINUTE`,
  ));

  // 'processed' always implies a delivery row exists (see processWebhookEvent), so this
  // only catches rows written before that guarantee - it cannot loop.
  const requeuedUndelivered = affected(await sequelize.query(
    `UPDATE crm_meta_webhook_events e
     JOIN crm_meta_leads l ON l.webhook_event_id = e.id
     LEFT JOIN crm_meta_lead_deliveries d ON d.meta_lead_id = l.id
     SET e.processing_status = 'pending', e.next_attempt_at = NULL, e.attempts = 0,
         e.error_message = 'Re-queued: lead was stored but never delivered to the CRM'
     WHERE d.id IS NULL AND e.processing_status = 'processed'
       AND l.created_at < NOW() - INTERVAL 10 MINUTE`,
  ));

  const due = await sequelize.query<{ id: number }>(
    `SELECT id FROM crm_meta_webhook_events
     WHERE (processing_status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
            AND received_at < NOW() - INTERVAL 1 MINUTE)
        OR (processing_status = 'failed' AND attempts < :max
            AND next_attempt_at IS NOT NULL AND next_attempt_at <= NOW())
     ORDER BY id ASC
     LIMIT :batch`,
    { replacements: { max: MAX_EVENT_ATTEMPTS, batch: opts.batch ?? 25 }, type: QueryTypes.SELECT },
  );

  let processed = 0;
  for (const { id } of due) {
    if (Date.now() - startedAt > budget) break; // the rest is picked up by the next run
    await processWebhookEvent(id);
    processed++;
  }

  await checkPipelineAlerts().catch((err) => console.error('[Meta Recovery] alert check failed:', err));

  return { stalledEvents, stalledDeliveries, requeuedUndelivered, processed };
}

/**
 * Retries all scheduled delivery records where next_retry_at <= NOW().
 * Called from the cron endpoint.
 */
export async function retryFailedDeliveries(): Promise<{ processed: number; errors: number }> {
  const due = await sequelize.query<{
    id: number;
    meta_lead_id: number;
    request_payload: string | Record<string, unknown>;
    retry_count: number;
  }>(
    `SELECT id, meta_lead_id, request_payload, retry_count
     FROM crm_meta_lead_deliveries
     WHERE status = 'retry_scheduled'
       AND next_retry_at <= NOW()
     ORDER BY next_retry_at ASC
     LIMIT 50`,
    { type: QueryTypes.SELECT }
  );

  let processed = 0;
  let errors = 0;

  for (const delivery of due) {
    try {
      // Claim atomically: skip it if another worker already took it.
      const claimed = affected(await sequelize.query(
        `UPDATE crm_meta_lead_deliveries SET status = 'processing', updated_at = NOW()
         WHERE id = :id AND status = 'retry_scheduled'`,
        { replacements: { id: delivery.id } },
      ));
      if (claimed !== 1) continue;

      const payload = typeof delivery.request_payload === 'string' ? JSON.parse(delivery.request_payload) : delivery.request_payload;
      const result = await deliverToCrm(payload);
      const newRetryCount = delivery.retry_count + 1;

      if (result.success) {
        await sequelize.query(
          `UPDATE crm_meta_lead_deliveries
           SET status = 'delivered', response_status = :status, response_body = :body,
               delivered_at = NOW(), updated_at = NOW()
           WHERE id = :id`,
          { replacements: { status: result.status, body: result.body, id: delivery.id }, type: QueryTypes.UPDATE }
        );
      } else {
        const retryAt = nextRetryAt(newRetryCount);
        await sequelize.query(
          `UPDATE crm_meta_lead_deliveries
           SET status = :status, response_status = :respStatus, response_body = :body,
               last_error = :error, retry_count = :retryCount, next_retry_at = :retryAt, updated_at = NOW()
           WHERE id = :id`,
          {
            replacements: {
              status: retryAt ? 'retry_scheduled' : 'failed',
              respStatus: result.status,
              body: result.body,
              error: result.error,
              retryCount: newRetryCount,
              retryAt,
              id: delivery.id,
            },
            type: QueryTypes.UPDATE,
          }
        );
      }
      processed++;
    } catch (err) {
      errors++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Meta Retry] Delivery ${delivery.id} failed:`, msg);
      await sequelize.query(
        `UPDATE crm_meta_lead_deliveries
         SET status = 'retry_scheduled', last_error = :error, updated_at = NOW()
         WHERE id = :id`,
        { replacements: { error: msg, id: delivery.id }, type: QueryTypes.UPDATE }
      ).catch(() => {});
    }
  }

  return { processed, errors };
}
