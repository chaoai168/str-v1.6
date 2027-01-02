import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { dismissCompletedJobs, listVisibleJobs } from '@/lib/services/jobs';

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { searchParams } = new URL(request.url);
    const filter = (searchParams.get('filter') || 'all') as 'all' | 'active' | 'failed';
    const items = listVisibleJobs(getDb(), user, filter);
    return NextResponse.json({ items });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const body = (await request.json()) as { action?: string };
    if (body.action === 'dismiss_completed') {
      const dismissed = dismissCompletedJobs(getDb(), user);
      return NextResponse.json({ dismissed });
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
