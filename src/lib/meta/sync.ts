/**
 * Meta Lead Ads auto-sync.
 *
 * Keeps the CRM in step with Meta without anyone touching the dashboard:
 *  - new campaigns          -> crm_meta_campaign_cache
 *  - new Instant Forms and their questions -> crm_meta_forms + FORM-scope
 *    rows in crm_meta_lead_mappings (auto_generated = 1, never overwriting a
 *    mapping an admin already created)
 *  - leads whose webhook never arrived -> backfilled and run through the
 *    normal processor
 *  - Page -> app `leadgen` subscription kept in place
 *
 * Triggered from: the in-process cron (meta-sync-cron.ts), the HTTP cron
 * route (/api/cron/meta-sync, for Vercel), the admin "Sync now" button, and
 * lazily from the lead processor the first time an unknown form delivers a lead.
 */

import crypto from 'crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import {
  fetchCampaigns,
  fetchPageLeadForms,
  fetchLeadForm,
  fetchFormLeads,
  ensurePageSubscribed,
  registerAppWebhook,
} from './graph-api';
import { suggestMappingsForForm, suggestCrmField, normalizeFieldKey } from './auto-map';
import { processWebhookEvent } from './processor';
import { ensureMetaCampaignNameColumn } from '@/lib/ensureMetaCampaignNameColumn';
import { computeBackfillHours } from './reliability';
import type { MetaLeadForm } from './types';

// ── Schema (self-migrating; see migrations/20261020_meta_auto_sync.sql) ──────

let schemaReady: Promise<void> | null = null;

async function addColumnIfMissing(table: string, column: string, ddl: string) {
  const [rows] = await sequelize.query(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column`,
    { replacements: { table, column } },
  ) as unknown as [Array<{ cnt: number }>];
  if (Number(rows?.[0]?.cnt || 0) === 0) {
    await sequelize.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

async function addIndexIfMissing(table: string, index: string, columns: string) {
  const [rows] = await sequelize.query(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME = :index`,
    { replacements: { table, index } },
  ) as unknown as [Array<{ cnt: number }>];
  if (Number(rows?.[0]?.cnt || 0) === 0) {
    await sequelize.query(`ALTER TABLE ${table} ADD INDEX ${index} ${columns}`);
  }
}

export function ensureMetaSyncSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS crm_meta_forms (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          form_id VARCHAR(64) NOT NULL,
          page_id VARCHAR(64) NULL,
          form_name VARCHAR(255) NULL,
          status VARCHAR(32) NULL,
          locale VARCHAR(16) NULL,
          questions JSON NULL,
          question_count INT NOT NULL DEFAULT 0,
          auto_mapped_count INT NOT NULL DEFAULT 0,
          meta_created_time DATETIME NULL,
          last_synced_at DATETIME NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY uq_mf_form_id (form_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await addColumnIfMissing('crm_meta_lead_mappings', 'auto_generated', 'TINYINT(1) NOT NULL DEFAULT 0');
      await addColumnIfMissing('crm_meta_settings', 'last_auto_sync_at', 'DATETIME NULL');
      await addColumnIfMissing('crm_meta_settings', 'last_auto_sync_summary', 'TEXT NULL');
      await addColumnIfMissing('crm_meta_settings', 'webhook_subscribed_at', 'DATETIME NULL');
      // Reliability: per-event retry state, so a failed lead is retried with backoff
      // instead of staying 'failed' (or stuck 'processing') forever.
      await addColumnIfMissing('crm_meta_webhook_events', 'attempts', 'INT UNSIGNED NOT NULL DEFAULT 0');
      await addColumnIfMissing('crm_meta_webhook_events', 'next_attempt_at', 'DATETIME NULL');
      await addColumnIfMissing('crm_meta_webhook_events', 'processing_started_at', 'DATETIME NULL');
      await addIndexIfMissing('crm_meta_webhook_events', 'idx_mwe_status_next', '(processing_status, next_attempt_at)');
      // Token lifecycle: renewable user token (encrypted), last health check, alert throttles.
      await addColumnIfMissing('crm_meta_settings', 'user_access_token_encrypted', 'TEXT NULL');
      await addColumnIfMissing('crm_meta_settings', 'token_health', 'TEXT NULL');
      await addColumnIfMissing('crm_meta_settings', 'token_checked_at', 'DATETIME NULL');
      await addColumnIfMissing('crm_meta_settings', 'token_alerted_at', 'DATETIME NULL');
      await addColumnIfMissing('crm_meta_settings', 'pipeline_alerted_at', 'DATETIME NULL');
      await addColumnIfMissing('crm_meta_settings', 'last_backfill_ok_at', 'DATETIME NULL');
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

// ── Config ───────────────────────────────────────────────────────────────────

export interface MetaSyncConfig {
  enabled: boolean;
  pageId: string | null;
  adAccountId: string | null;
}

/** DB settings win; META_PAGE_ID / META_AD_ACCOUNT_ID env vars are the fallback. */
export async function getMetaSyncConfig(): Promise<MetaSyncConfig> {
  const [row] = await sequelize.query<{ is_enabled: number; page_id: string | null; ad_account_id: string | null }>(
    `SELECT is_enabled, page_id, ad_account_id FROM crm_meta_settings WHERE id = 1 LIMIT 1`,
    { type: QueryTypes.SELECT },
  );
  const pageId = (row?.page_id || process.env.META_PAGE_ID || '').trim() || null;
  const adAccountId = (row?.ad_account_id || process.env.META_AD_ACCOUNT_ID || '').trim().replace(/^act_/i, '') || null;
  return { enabled: !!row?.is_enabled, pageId, adAccountId };
}

const toMysqlDate = (v?: string | null) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19).replace('T', ' ');
};

// ── Campaigns ────────────────────────────────────────────────────────────────

export async function syncCampaigns(adAccountId: string): Promise<{ synced: number; renamedLeads: number }> {
  const campaigns = await fetchCampaigns(adAccountId);
  for (const c of campaigns) {
    const insight = c.insights?.data?.[0];
    await sequelize.query(
      `INSERT INTO crm_meta_campaign_cache
         (campaign_id, campaign_name, status, objective, daily_budget, lifetime_budget,
          spend, impressions, clicks, raw_data, last_synced_at)
       VALUES (:id, :name, :status, :objective, :daily_budget, :lifetime_budget,
               :spend, :impressions, :clicks, :rawData, NOW())
       ON DUPLICATE KEY UPDATE
         campaign_name = VALUES(campaign_name), status = VALUES(status),
         objective = VALUES(objective), daily_budget = VALUES(daily_budget),
         lifetime_budget = VALUES(lifetime_budget), spend = VALUES(spend),
         impressions = VALUES(impressions), clicks = VALUES(clicks),
         raw_data = VALUES(raw_data), last_synced_at = NOW(), updated_at = NOW()`,
      {
        replacements: {
          id: c.id, name: c.name ?? null, status: c.status ?? null,
          objective: c.objective ?? null,
          daily_budget: c.daily_budget ? parseFloat(c.daily_budget) / 100 : null,
          lifetime_budget: c.lifetime_budget ? parseFloat(c.lifetime_budget) / 100 : null,
          spend: insight?.spend ? parseFloat(insight.spend) : 0,
          impressions: insight?.impressions ? parseInt(insight.impressions) : 0,
          clicks: insight?.clicks ? parseInt(insight.clicks) : 0,
          rawData: JSON.stringify(c),
        },
        type: QueryTypes.INSERT,
      },
    );
  }

  // A campaign renamed in Ads Manager must not leave its existing leads (and the
  // Leads-list campaign filter / assignment rules keyed on the name) on the old
  // name: re-stamp every lead from the campaign id Meta reported for it.
  let renamedLeads = 0;
  try {
    await ensureMetaCampaignNameColumn();
    await sequelize.query(
      `UPDATE crm_meta_leads ml
       JOIN crm_meta_campaign_cache c ON c.campaign_id = ml.campaign_id
       SET ml.campaign_name = c.campaign_name
       WHERE c.campaign_name IS NOT NULL AND c.campaign_name <> ''
         AND (ml.campaign_name IS NULL OR ml.campaign_name <> c.campaign_name)`,
    );
    const [res] = await sequelize.query(
      `UPDATE crm_forum_leads l
       JOIN crm_meta_leads ml ON ml.meta_lead_id = l.meta_leadgen_id
       JOIN crm_meta_campaign_cache c ON c.campaign_id = ml.campaign_id
       SET l.meta_campaign_name = LEFT(c.campaign_name, 255)
       WHERE c.campaign_name IS NOT NULL AND c.campaign_name <> ''
         AND (l.meta_campaign_name IS NULL OR l.meta_campaign_name <> LEFT(c.campaign_name, 255))`,
    ) as unknown as [{ affectedRows?: number }];
    renamedLeads = Number(res?.affectedRows || 0);
  } catch (err) {
    console.warn('[Meta Sync] campaign rename propagation failed:', err instanceof Error ? err.message : err);
  }

  await sequelize.query(
    `UPDATE crm_meta_campaign_cache c
     SET c.leads_count = (SELECT COUNT(*) FROM crm_meta_leads ml WHERE ml.campaign_id = c.campaign_id)`,
    { type: QueryTypes.UPDATE },
  );
  await sequelize.query(`UPDATE crm_meta_settings SET last_campaign_sync_at = NOW() WHERE id = 1`, { type: QueryTypes.UPDATE });
  return { synced: campaigns.length, renamedLeads };
}

// ── Forms + auto mapping ─────────────────────────────────────────────────────

/** Upserts one form and creates any missing FORM-scope mappings for its questions. */
export async function upsertFormAndMappings(
  form: MetaLeadForm,
  pageId: string | null,
): Promise<{ isNew: boolean; mappingsCreated: number; mappingsRemoved: number }> {
  await ensureMetaSyncSchema();
  const questions = form.questions ?? [];

  const [existing] = await sequelize.query<{ id: number }>(
    `SELECT id FROM crm_meta_forms WHERE form_id = :formId LIMIT 1`,
    { replacements: { formId: form.id }, type: QueryTypes.SELECT },
  );

  // Mappings already in effect for this form: GLOBAL ones plus anything the
  // admin (or an earlier sync) created at FORM scope. Never duplicate/override them.
  const current = await sequelize.query<{ scope_type: string; form_id: string | null; meta_field_key: string; crm_field_key: string }>(
    `SELECT scope_type, form_id, meta_field_key, crm_field_key
     FROM crm_meta_lead_mappings
     WHERE scope_type = 'GLOBAL' OR (scope_type = 'FORM' AND form_id = :formId)`,
    { replacements: { formId: form.id }, type: QueryTypes.SELECT },
  );
  const takenMetaKeys = new Set(current.map(m => normalizeFieldKey(m.meta_field_key)));
  const takenCrmKeys = new Set(current.filter(m => m.scope_type === 'FORM').map(m => m.crm_field_key));

  let mappingsCreated = 0;
  for (const s of suggestMappingsForForm(questions)) {
    if (takenMetaKeys.has(s.metaFieldKey) || takenCrmKeys.has(s.crmFieldKey)) continue;
    await sequelize.query(
      `INSERT INTO crm_meta_lead_mappings
         (scope_type, form_id, meta_field_key, crm_field_key, is_enabled, sort_order, auto_generated)
       VALUES ('FORM', :formId, :meta, :crm, 1, 100, 1)`,
      { replacements: { formId: form.id, meta: s.metaFieldKey, crm: s.crmFieldKey }, type: QueryTypes.INSERT },
    );
    takenMetaKeys.add(s.metaFieldKey);
    takenCrmKeys.add(s.crmFieldKey);
    mappingsCreated++;
  }

  // The form was edited on Meta and a question was removed/renamed: drop the
  // mappings the sync itself generated for it. Admin-created mappings
  // (auto_generated = 0) are never touched, and an empty question list (a
  // failed/partial Graph response) never prunes anything.
  let mappingsRemoved = 0;
  const liveKeys = questions.filter((q) => q?.key).map((q) => normalizeFieldKey(q.key));
  if (liveKeys.length > 0) {
    const [res] = await sequelize.query(
      `DELETE FROM crm_meta_lead_mappings
       WHERE scope_type = 'FORM' AND form_id = :formId AND auto_generated = 1
         AND meta_field_key NOT IN (:liveKeys)`,
      { replacements: { formId: form.id, liveKeys } },
    ) as unknown as [{ affectedRows?: number }];
    mappingsRemoved = Number(res?.affectedRows || 0);
  }

  const [{ cnt }] = await sequelize.query<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM crm_meta_lead_mappings WHERE scope_type = 'FORM' AND form_id = :formId AND is_enabled = 1`,
    { replacements: { formId: form.id }, type: QueryTypes.SELECT },
  );

  await sequelize.query(
    `INSERT INTO crm_meta_forms
       (form_id, page_id, form_name, status, locale, questions, question_count,
        auto_mapped_count, meta_created_time, last_synced_at)
     VALUES (:formId, :pageId, :name, :status, :locale, :questions, :qCount, :mapped, :created, NOW())
     ON DUPLICATE KEY UPDATE
       page_id = VALUES(page_id), form_name = VALUES(form_name), status = VALUES(status),
       locale = VALUES(locale), questions = VALUES(questions), question_count = VALUES(question_count),
       auto_mapped_count = VALUES(auto_mapped_count), last_synced_at = NOW()`,
    {
      replacements: {
        formId: form.id,
        pageId,
        name: form.name ?? null,
        status: form.status ?? null,
        locale: form.locale ?? null,
        questions: JSON.stringify(questions),
        qCount: questions.length,
        mapped: Number(cnt || 0),
        created: toMysqlDate(form.created_time),
      },
      type: QueryTypes.INSERT,
    },
  );

  return { isNew: !existing, mappingsCreated, mappingsRemoved };
}

/**
 * Drops auto-generated mappings the current rules would no longer create (e.g. a
 * yes/no question once mapped to DestinationCountry, whose answers the CRM rejects).
 * Admin-created mappings (auto_generated = 0) are never touched. The form's next
 * changed sync, or a lead from it, re-suggests a correct mapping if one exists.
 */
async function pruneStaleAutoMappings(forms: MetaLeadForm[]): Promise<number> {
  const questionsByForm = new Map(forms.map((f) => [String(f.id), f.questions ?? []]));
  const auto = await sequelize.query<{ id: number; form_id: string; meta_field_key: string; crm_field_key: string }>(
    `SELECT id, form_id, meta_field_key, crm_field_key FROM crm_meta_lead_mappings
     WHERE scope_type = 'FORM' AND auto_generated = 1`,
    { type: QueryTypes.SELECT },
  );
  const stale = auto.filter((m) => {
    const questions = questionsByForm.get(String(m.form_id));
    if (!questions) return false; // form not returned by Meta this run - leave it alone
    const q = questions.find((x) => x?.key && normalizeFieldKey(x.key) === m.meta_field_key);
    if (!q) return false; // removed questions are handled by upsertFormAndMappings
    return suggestCrmField(q) !== m.crm_field_key;
  }).map((m) => m.id);
  if (!stale.length) return 0;
  await sequelize.query(`DELETE FROM crm_meta_lead_mappings WHERE id IN (:ids)`, { replacements: { ids: stale } });
  console.log(`[Meta Sync] removed ${stale.length} auto-mapping(s) the current rules no longer produce`);
  return stale.length;
}

/** Key-order-independent JSON (MySQL's JSON column re-orders object keys). */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>).sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

const formSignature = (f: { name?: string | null; status?: string | null; locale?: string | null; questions?: unknown }) =>
  stableJson({ name: f.name ?? null, status: f.status ?? null, locale: f.locale ?? null, questions: f.questions ?? [] });

export async function syncForms(pageId: string): Promise<{ forms: number; newForms: number; mappingsCreated: number; mappingsRemoved: number; unchanged: number }> {
  await ensureMetaSyncSchema();
  const forms = await fetchPageLeadForms(pageId);

  // Only forms that are new or were edited on Meta need the (query-heavy) mapping
  // work; unchanged ones just get their last_synced_at bumped in one statement.
  const stored = await sequelize.query<{ form_id: string; form_name: string | null; status: string | null; locale: string | null; questions: unknown }>(
    `SELECT form_id, form_name, status, locale, questions FROM crm_meta_forms`,
    { type: QueryTypes.SELECT },
  );
  const storedSig = new Map(stored.map((r) => {
    let questions: unknown = r.questions;
    if (typeof questions === 'string') { try { questions = JSON.parse(questions); } catch { questions = []; } }
    return [String(r.form_id), formSignature({ name: r.form_name, status: r.status, locale: r.locale, questions })];
  }));

  const unchangedIds: string[] = [];
  let newForms = 0;
  let mappingsCreated = 0;
  let mappingsRemoved = 0;
  for (const form of forms) {
    if (storedSig.get(String(form.id)) === formSignature(form)) {
      unchangedIds.push(form.id);
      continue;
    }
    const r = await upsertFormAndMappings(form, pageId);
    if (r.isNew) newForms++;
    mappingsCreated += r.mappingsCreated;
    mappingsRemoved += r.mappingsRemoved;
  }
  if (unchangedIds.length) {
    await sequelize.query(
      `UPDATE crm_meta_forms SET last_synced_at = NOW() WHERE form_id IN (:ids)`,
      { replacements: { ids: unchangedIds }, type: QueryTypes.UPDATE },
    );
  }
  mappingsRemoved += await pruneStaleAutoMappings(forms);
  return { forms: forms.length, newForms, mappingsCreated, mappingsRemoved, unchanged: unchangedIds.length };
}

/**
 * Called by the lead processor before it builds a payload: if this form has
 * never been seen (brand new form, webhook arrived before any cron run) it is
 * fetched and auto-mapped on the spot. Returns the form name when known.
 * Best-effort - never throws.
 */
// A known form is only re-fetched at most this often, so a lead carrying a field
// Meta never lists in the form's questions cannot trigger a Graph call per lead.
const FORM_REFRESH_MIN_AGE_SECONDS = 300;

export async function ensureFormSynced(
  formId: string,
  pageId: string | null,
  fieldKeys: string[] = [],
): Promise<string | null> {
  try {
    await ensureMetaSyncSchema();
    const [known] = await sequelize.query<{ form_name: string | null; questions: unknown; age: number | null }>(
      `SELECT form_name, questions, TIMESTAMPDIFF(SECOND, last_synced_at, NOW()) AS age
       FROM crm_meta_forms WHERE form_id = :formId LIMIT 1`,
      { replacements: { formId }, type: QueryTypes.SELECT },
    );

    if (known) {
      // Known form: refresh only if this lead answers a question we have never
      // seen (the form was edited on Meta since the last sync) and the stored
      // copy is not brand new.
      if (!fieldKeys.length) return known.form_name;
      let stored: Array<{ key?: string }> = [];
      try {
        stored = typeof known.questions === 'string' ? JSON.parse(known.questions) : (known.questions as Array<{ key?: string }>) ?? [];
      } catch { stored = []; }
      const storedKeys = new Set(stored.filter((q) => q?.key).map((q) => normalizeFieldKey(String(q.key))));
      const hasUnseenField = fieldKeys.some((k) => !storedKeys.has(normalizeFieldKey(k)));
      const stale = known.age === null || Number(known.age) > FORM_REFRESH_MIN_AGE_SECONDS;
      if (!hasUnseenField || !stale) return known.form_name;
    }

    const form = await fetchLeadForm(formId);
    if (!form) return known?.form_name ?? null;
    await upsertFormAndMappings(form, pageId);
    return form.name ?? known?.form_name ?? null;
  } catch (err) {
    console.warn(`[Meta Sync] ensureFormSynced(${formId}) failed:`, err instanceof Error ? err.message : err);
    return null;
  }
}

// ── Backfill ─────────────────────────────────────────────────────────────────

/**
 * Finds leads Meta has but the CRM doesn't (webhook dropped, server down, token
 * expired for a while) and pushes them through the normal processor.
 */
export interface BackfillResult {
  checked: number;
  queued: number;
  processed: number;
  hours: number;
  failedForms: number;
  capped: boolean;
}

const BACKFILL_QUEUE_CAP = 2000;

export async function backfillMissedLeads(hours = 48, opts: { deadline?: number } = {}): Promise<BackfillResult> {
  await ensureMetaSyncSchema();
  const forms = await sequelize.query<{ form_id: string }>(
    `SELECT form_id FROM crm_meta_forms WHERE status IS NULL OR UPPER(status) = 'ACTIVE'`,
    { type: QueryTypes.SELECT },
  );
  const since = Math.floor(Date.now() / 1000) - hours * 3600;
  let checked = 0;
  let failedForms = 0;
  const queuedIds: number[] = [];

  for (const { form_id: formId } of forms) {
    if (queuedIds.length >= BACKFILL_QUEUE_CAP) break;
    let leads;
    try {
      leads = await fetchFormLeads(formId, since);
    } catch (err) {
      console.warn(`[Meta Sync] backfill of form ${formId} failed:`, err instanceof Error ? err.message : err);
      failedForms++;
      continue;
    }
    checked += leads.length;
    if (!leads.length) continue;

    // Two set queries per form instead of two per lead: this runs every 15 minutes
    // against a remote database, so per-lead round trips are what made it time out.
    const ids = leads.map((l) => l.id);
    const have = new Set((await sequelize.query<{ meta_lead_id: string }>(
      `SELECT meta_lead_id FROM crm_meta_leads WHERE meta_lead_id IN (:ids)`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    )).map((r) => String(r.meta_lead_id)));
    const missing = leads.filter((l) => !have.has(String(l.id)));
    if (!missing.length) continue;

    const events = await sequelize.query<{ id: number; leadgen_id: string; processing_status: string; age_min: number }>(
      `SELECT e.id, e.leadgen_id, e.processing_status, TIMESTAMPDIFF(MINUTE, e.received_at, NOW()) AS age_min
       FROM crm_meta_webhook_events e
       JOIN (SELECT leadgen_id, MAX(id) AS id FROM crm_meta_webhook_events
             WHERE leadgen_id IN (:ids) GROUP BY leadgen_id) latest ON latest.id = e.id`,
      { replacements: { ids: missing.map((l) => l.id) }, type: QueryTypes.SELECT },
    );
    const eventByLead = new Map(events.map((e) => [String(e.leadgen_id), e]));

    for (const lead of missing) {
      if (queuedIds.length >= BACKFILL_QUEUE_CAP) break;
      const event = eventByLead.get(String(lead.id));
      if (event) {
        // Already queued, or in flight and recent: the sweep/after() will finish it.
        if (event.processing_status === 'pending') continue;
        if (event.processing_status === 'processing' && Number(event.age_min) < 10) continue;
        await sequelize.query(
          `UPDATE crm_meta_webhook_events
           SET processing_status = 'pending', error_message = 'Re-queued by backfill', next_attempt_at = NULL, attempts = 0
           WHERE id = :id`,
          { replacements: { id: event.id }, type: QueryTypes.UPDATE },
        );
        queuedIds.push(event.id);
      } else {
        const hash = crypto.createHash('sha256').update(`backfill:${lead.id}`).digest('hex');
        const [insertId] = await sequelize.query(
          `INSERT INTO crm_meta_webhook_events
             (event_hash, leadgen_id, page_id, form_id, campaign_id, adset_id, ad_id,
              raw_payload, signature_validated, processing_status)
           VALUES (:hash, :leadgenId, NULL, :formId, :campaignId, :adsetId, :adId, :raw, 0, 'pending')
           ON DUPLICATE KEY UPDATE processing_status = 'pending', next_attempt_at = NULL, id = LAST_INSERT_ID(id)`,
          {
            replacements: {
              hash, leadgenId: lead.id, formId,
              campaignId: lead.campaign_id ?? null, adsetId: lead.adset_id ?? null, adId: lead.ad_id ?? null,
              raw: JSON.stringify({ source: 'backfill', leadgen_id: lead.id, form_id: formId }),
            },
            type: QueryTypes.INSERT,
          },
        ) as unknown as [number, number];
        queuedIds.push(Number(insertId));
      }
    }
  }

  // Process what fits in this run's time budget; the 5-minute recovery sweep
  // (recoverMetaPipeline) works through the rest of the queue.
  let processed = 0;
  for (const id of queuedIds) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    await processWebhookEvent(id);
    processed++;
  }

  return { checked, queued: queuedIds.length, processed, hours, failedForms, capped: queuedIds.length >= BACKFILL_QUEUE_CAP };
}

// ── Orchestrator ─────────────────────────────────────────────────────────────

export interface MetaSyncSummary {
  ok: boolean;
  skipped?: string;
  campaigns?: { synced: number; renamedLeads: number };
  forms?: { forms: number; newForms: number; mappingsCreated: number; mappingsRemoved: number; unchanged: number };
  backfill?: BackfillResult;
  tokens?: { ok: boolean; renewed: string[]; problems: string[] };
  pageSubscription?: { subscribed: boolean; changed: boolean };
  webhookRegistered?: boolean;
  errors: string[];
  ranAt: string;
}

let running = false;

export async function runMetaAutoSync(opts: { registerWebhookUrl?: string; backfillHours?: number; timeBudgetMs?: number } = {}): Promise<MetaSyncSummary> {
  const summary: MetaSyncSummary = { ok: true, errors: [], ranAt: new Date().toISOString() };
  // Leave headroom under the route's maxDuration (300s) so the run always finishes
  // and records its summary; queued work is finished by the recovery sweep.
  const deadline = Date.now() + (opts.timeBudgetMs ?? 200_000);
  if (running) return { ...summary, skipped: 'A sync is already running' };
  running = true;

  try {
    await ensureMetaSyncSchema();
    // Token health first and regardless of the on/off switch: renewing a token that is
    // about to expire must not wait for someone to enable the integration. Dynamic
    // import keeps token-manager -> sync -> token-manager out of the static graph.
    try {
      const { checkMetaTokens } = await import('./token-manager');
      const health = await checkMetaTokens();
      summary.tokens = { ok: health.ok, renewed: health.renewed, problems: health.problems };
    } catch (err) {
      summary.errors.push(`token check: ${err instanceof Error ? err.message : String(err)}`);
    }

    const cfg = await getMetaSyncConfig();
    if (!cfg.enabled) return { ...summary, skipped: 'Integration is disabled in Meta settings' };

    const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (err) {
        summary.ok = false;
        summary.errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      }
    };

    if (opts.registerWebhookUrl) {
      summary.webhookRegistered = !!(await step('webhook registration', async () => {
        await registerAppWebhook(opts.registerWebhookUrl!);
        return true;
      }));
    }

    if (cfg.adAccountId) {
      summary.campaigns = await step('campaigns', () => syncCampaigns(cfg.adAccountId!));
    } else {
      summary.errors.push('campaigns: no Ad Account ID (set it in settings or META_AD_ACCOUNT_ID)');
    }

    if (cfg.pageId) {
      summary.pageSubscription = await step('page subscription', async () => {
        const r = await ensurePageSubscribed(cfg.pageId!);
        if (r.changed) await sequelize.query(`UPDATE crm_meta_settings SET webhook_subscribed_at = NOW() WHERE id = 1`);
        return r;
      });
      summary.forms = await step('forms', () => syncForms(cfg.pageId!));
      // After forms, so brand-new forms are known and mapped before their leads are processed.
      // Reach back to the last clean backfill (min 48h, max Meta's 90 days), so an outage or
      // a dead token for any length of time is fully recovered by the first good run.
      const [{ last_backfill_ok_at: lastOk } = { last_backfill_ok_at: null }] = await sequelize.query<{ last_backfill_ok_at: string | Date | null }>(
        `SELECT last_backfill_ok_at FROM crm_meta_settings WHERE id = 1 LIMIT 1`,
        { type: QueryTypes.SELECT },
      );
      const hours = opts.backfillHours ?? computeBackfillHours(lastOk ? new Date(lastOk) : null);
      summary.backfill = await step('backfill', () => backfillMissedLeads(hours, { deadline }));
      if (summary.backfill && summary.backfill.failedForms === 0 && !summary.backfill.capped) {
        await sequelize.query(`UPDATE crm_meta_settings SET last_backfill_ok_at = NOW() WHERE id = 1`, { type: QueryTypes.UPDATE });
      } else if (summary.backfill?.failedForms) {
        summary.errors.push(`backfill: ${summary.backfill.failedForms} form(s) could not be read from Meta`);
      }
    } else {
      summary.errors.push('forms: no Page ID (set it in settings or META_PAGE_ID)');
    }

    if (summary.errors.length) summary.ok = false;

    await sequelize.query(
      `UPDATE crm_meta_settings SET last_auto_sync_at = NOW(), last_auto_sync_summary = :s WHERE id = 1`,
      { replacements: { s: JSON.stringify(summary).slice(0, 8000) }, type: QueryTypes.UPDATE },
    );
    return summary;
  } finally {
    running = false;
  }
}
