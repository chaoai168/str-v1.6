import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { resetReservationSendLock, verifyReservationSendLock } from '@/lib/services/reservations';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await context.params;
    const reservationId = Number(id);
    if (!Number.isInteger(reservationId) || reservationId <= 0) {
      return NextResponse.json({ error: 'Invalid reservation id' }, { status: 400 });
    }

    const body = (await request.json()) as { action?: 'verify' | 'reset' };
    const db = getDb();

    if (body.action === 'reset') {
      const result = await resetReservationSendLock(db, user, reservationId);
      return NextResponse.json({ ok: true, action: 'reset', ...result });
    }

    const result = await verifyReservationSendLock(db, user, reservationId);
    return NextResponse.json({ ok: true, action: 'verify', ...result });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
