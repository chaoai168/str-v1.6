import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, requireRequestUser } from '@/lib/services/auth';
import { runProactiveAutoHeal } from '@/lib/services/autoheal';
import { isBeds24Configured, runIncrementalSync } from '@/lib/services/beds24';
import { getSystemHealthOverview, refreshAllPipelineHealth } from '@/lib/services/health';
import { runReadOnlyMirrorAndBackup } from '@/lib/services/mirror';

export async function GET(request: Request) {
  try {
    await requireRequestUser();
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const refresh = searchParams.get('refresh') === '1';
    const health = refresh ? refreshAllPipelineHealth(db) : getSystemHealthOverview(db);
    if (!health.pipelines.length) {
      return NextResponse.json({ health: refreshAllPipelineHealth(db) });
    }
    return NextResponse.json({ health });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    assertOwner(user);
    const db = getDb();
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'auto_heal' | 'raise_floor';
      pipeline?: string;
    };

    if (body.action === 'auto_heal' || body.pipeline === 'financial_integrity') {
      const res = await runProactiveAutoHeal(db, user.email, {
        syncBeds24: body.action === 'auto_heal',
        raiseBelowFloor: body.action === 'auto_heal',
      });
      return NextResponse.json({
        health: res.health,
        autoHeal: res,
        detail: res.actionsTaken.length ? res.actionsTaken.join(' · ') : 'Everything already clean — zero fixes needed.',
      });
    }

    if (body.action === 'raise_floor' || body.pipeline === 'pricing_guardrails') {
      const res = await runProactiveAutoHeal(db, user.email, { raiseBelowFloor: true });
      return NextResponse.json({
        health: res.health,
        detail: res.actionsTaken[0] || 'All open dates already meet 40% floor.',
      });
    }

    let actionNote = 'Re-ran all pipeline integrity checks.';
    if (body.pipeline === 'beds24_bookings') {
      if (isBeds24Configured()) {
        const res = await runIncrementalSync(db);
        actionNote = res.detail;
      } else {
        actionNote = 'Beds24 token not configured — verified local reservation cache.';
      }
    } else if (body.pipeline === 'mirror_backup') {
      const m = runReadOnlyMirrorAndBackup(db);
      actionNote = `Mirror backup exported (${m.backupFile}).`;
    }

    const health = refreshAllPipelineHealth(db);
    return NextResponse.json({ health, detail: actionNote });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
