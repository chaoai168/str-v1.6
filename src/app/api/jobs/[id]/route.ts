import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { dismissJob } from '@/lib/services/jobs';
import { verifyJobOutcome } from '@/lib/services/reservations';

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await ctx.params;
    const body = (await request.json()) as { action?: 'dismiss' | 'verify' };
    const db = getDb();

    if (body.action === 'dismiss') {
      const ok = dismissJob(db, user, id);
      return NextResponse.json({ ok });
    }
    if (body.action === 'verify') {
      const result = await verifyJobOutcome(db, user, id);
      return NextResponse.json(result);
    }
    return NextResponse.json({ error: 'Unknown job action' }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
