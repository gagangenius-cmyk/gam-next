/**
 * Admin alerts for the Meta Lead Ads integration: a token that cannot be renewed
 * automatically, or leads that could not be stored. Each kind is sent at most once
 * per 24h (claimed atomically, so parallel cron runs cannot double-send) as an
 * in-app notification to the CEO role, plus email to META_ALERT_EMAILS when set.
 */

import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { notifyCeo } from '@/lib/notify';
import { sendEmail } from '@/lib/mailer';

type AlertKind = 'token' | 'pipeline';

const THROTTLE_COLUMN: Record<AlertKind, string> = {
  token: 'token_alerted_at',
  pipeline: 'pipeline_alerted_at',
};

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Returns true when the alert was sent, false when throttled. Never throws. */
export async function sendMetaAlert(kind: AlertKind, title: string, lines: string[]): Promise<boolean> {
  const message = lines.join('\n');
  // Always visible in the server logs, even when throttled.
  console.error(`[Meta Alert:${kind}] ${title}\n${message}`);

  try {
    const column = THROTTLE_COLUMN[kind];
    const [res] = await sequelize.query(
      `UPDATE crm_meta_settings SET ${column} = NOW()
       WHERE id = 1 AND (${column} IS NULL OR ${column} < NOW() - INTERVAL 24 HOUR)`,
    ) as unknown as [{ affectedRows?: number }];
    if (Number(res?.affectedRows || 0) !== 1) return false;

    await notifyCeo({
      type: 'meta_integration_alert',
      title,
      message: message.slice(0, 1000),
      priority: 'high',
      link: '/admin/meta-leads/settings',
      dedupeSeconds: 0,
    });

    const recipients = (process.env.META_ALERT_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const html = `<p><strong>${escapeHtml(title)}</strong></p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`
      + `<p>Open <a href="${escapeHtml((process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/$/, ''))}/admin/meta-leads/settings">Meta Lead Ads settings</a>.</p>`;
    await Promise.all(recipients.map((to) =>
      sendEmail({ to, subject: `[CRM] ${title}`, html, text: `${title}\n${message}` })
        .catch((err) => console.error(`[Meta Alert] email to ${to} failed:`, err instanceof Error ? err.message : err)),
    ));
    return true;
  } catch (err) {
    console.error('[Meta Alert] could not send alert:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Raises one pipeline alert when leads were given up on or are waiting too long. */
export async function checkPipelineAlerts(): Promise<void> {
  const [[givenUp], [failedDeliveries], [backlog]] = await Promise.all([
    sequelize.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM crm_meta_webhook_events
       WHERE processing_status = 'failed' AND next_attempt_at IS NULL
         AND processed_at > NOW() - INTERVAL 7 DAY`,
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM crm_meta_lead_deliveries
       WHERE status = 'failed' AND updated_at > NOW() - INTERVAL 7 DAY`,
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<{ n: number; reason: string | null }>(
      `SELECT COUNT(*) AS n, MAX(error_message) AS reason FROM crm_meta_webhook_events
       WHERE processing_status IN ('pending', 'failed') AND received_at < NOW() - INTERVAL 2 HOUR
         AND NOT (processing_status = 'failed' AND next_attempt_at IS NULL)`,
      { type: QueryTypes.SELECT },
    ),
  ]);

  const lines: string[] = [];
  if (Number(givenUp?.n) > 0) {
    lines.push(`${givenUp.n} Meta lead(s) could not be fetched from Meta after every retry (last 7 days). They are listed under Meta Lead Ads > Webhook events.`);
  }
  if (Number(failedDeliveries?.n) > 0) {
    lines.push(`${failedDeliveries.n} Meta lead(s) were fetched but could not be saved as CRM leads (last 7 days). Use "Retry failed" on the Meta Lead Ads page after fixing the cause.`);
  }
  if (Number(backlog?.n) > 0) {
    lines.push(`${backlog.n} Meta lead(s) have been waiting more than 2 hours.${backlog.reason ? ` Latest reason: ${backlog.reason.slice(0, 300)}` : ''}`);
  }
  if (lines.length) await sendMetaAlert('pipeline', 'Meta Lead Ads: leads need attention', lines);
}
