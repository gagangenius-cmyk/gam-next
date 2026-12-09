import { cronSecretMatches } from '@/lib/cronAuth';
import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/sequelize';
import { processTemplateSends } from '@/lib/templateSend/processor';
import { processTransferNotices } from '@/lib/leadTransferNotices';
import { withCronRunLog } from '@/lib/cronRunLog';
import { processDueJobs } from '@/lib/jobQueue';
import { registerBuiltInJobHandlers } from '@/lib/job-queue-cron';

export const maxDuration = 60;

/**
 * GET|POST /api/cron/every-minute
 *
 * The three once-a-minute jobs (template sends, lead-transfer emails, job
 * queue) used to be three separate Vercel crons: three function invocations
 * and three sets of DB connections every minute, all day, competing with
 * staff traffic. This runs them together in one invocation. Each still
 * honours its own kill switch, and one failing does not stop the others.
 * The individual routes (/api/cron/template-sends etc.) still work for
 * manual runs.
 *
 * Protected with `Authorization: Bearer <CRON_SECRET>`; fails closed when
 * CRON_SECRET is not configured.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error('[cron/every-minute] CRON_SECRET is not configured');
    return new NextResponse('Server misconfiguration', { status: 500 });
  }
  if (!cronSecretMatches(request.headers.get('authorization'), secret)) return new NextResponse('Unauthorized', { status: 401 });

  await connectDB();

  const tasks: Record<string, () => Promise<unknown>> = {
    'template-sends': () => processTemplateSends({ timeBudgetMs: 45_000 }),
    'lead-transfer-emails': () => processTransferNotices(),
    'job-queue': () => {
      if (process.env.JOB_QUEUE_CRON_ENABLED === 'false') return Promise.resolve({ skipped: true, reason: 'disabled_by_env' });
      registerBuiltInJobHandlers();
      return withCronRunLog('job_queue_processor', () => processDueJobs());
    },
  };

  const names = Object.keys(tasks);
  const settled = await Promise.allSettled(names.map((name) => tasks[name]()));
  const results: Record<string, unknown> = {};
  let failed = 0;
  settled.forEach((outcome, i) => {
    if (outcome.status === 'fulfilled') {
      results[names[i]] = outcome.value;
    } else {
      failed += 1;
      console.error(`[cron/every-minute] ${names[i]} failed:`, outcome.reason);
      results[names[i]] = { error: 'failed' };
    }
  });

  return NextResponse.json({ success: failed === 0, results }, { status: failed === names.length ? 500 : 200 });
}

export { POST as GET };
