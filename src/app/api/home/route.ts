import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { listHomeFeed, markHomeFeedDone } from '@/lib/services/ops';
import { maybeRunProactivePricingAlerts } from '@/lib/services/proactive-pricing';

export async function GET() {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();
    maybeRunProactivePricingAlerts(db);
    return NextResponse.json({ items: listHomeFeed(db, user) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();
    const body = (await request.json()) as { action?: 'done'; id?: number };
    if (body.action === 'done' && body.id) {
      markHomeFeedDone(db, user, Number(body.id));
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Invalid home POST action' }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
