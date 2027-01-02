import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { listReservationsForUser } from '@/lib/services/reservations';

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('q') || '';
    const items = listReservationsForUser(getDb(), user, search);
    return NextResponse.json({ items, total: items.length });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
