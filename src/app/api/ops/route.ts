import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { requireRequestUser } from '@/lib/services/auth';
import { getCleaningSchedule } from '@/lib/services/ops';

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser();
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const month = searchParams.get('month') || 'this';
    return NextResponse.json(getCleaningSchedule(db, user, month));
  } catch (error) {
    return apiErrorResponse(error);
  }
}
