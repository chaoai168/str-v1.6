import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { requireRequestUser } from '@/lib/services/auth';
import { runIncrementalSync } from '@/lib/services/beds24';
import { emitAppEvent } from '@/lib/services/events';
import { completeJob, createJob, markJobRunning } from '@/lib/services/jobs';

export async function POST() {
  try {
    const user = await requireRequestUser();
    const db = getDb();

    const { job } = createJob(db, {
      lane: 'normal',
      action: 'sync_beds24',
      targetLabel: user.role === 'owner' ? 'All properties' : `${user.allowedPropertyIds.length} properties`,
      createdBy: user.email,
    });
    markJobRunning(db, job.id);

    try {
      const summary = await runIncrementalSync(db);
      const finished = completeJob(db, job.id, {
        status: 'completed',
        summary: summary.detail,
        detail: summary,
      });
      emitAppEvent({ type: 'sync_completed' });
      return NextResponse.json({ job: finished, summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync failed';
      const failed = completeJob(db, job.id, {
        status: 'failed',
        errorMessage: msg,
      });
      return NextResponse.json({ job: failed, error: msg }, { status: 502 });
    }
  } catch (error) {
    return apiErrorResponse(error);
  }
}
