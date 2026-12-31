import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import {
  CheckinHttpError,
  ensureCheckinTokenForReservation,
  getHostCheckinSummary,
  type HostGuestEditInput,
  rotateCheckinTokenForReservation,
  updateHostCheckinGuests,
  verifyCheckinSubmission,
} from '@/lib/services/checkin';
import { CheckinNotConfiguredError } from '@/lib/services/checkin-crypto';
import { emitAppEvent } from '@/lib/services/events';

function loadReservationPropertyId(resId: number): number | null {
  const row = getDb()
    .prepare('SELECT property_id FROM reservations WHERE id = ?')
    .get(resId) as { property_id: number } | undefined;
  return row ? row.property_id : null;
}

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { id } = await ctx.params;
    const resId = Number(id);
    if (!Number.isInteger(resId) || resId <= 0) {
      return NextResponse.json({ error: 'Invalid reservation ID' }, { status: 400 });
    }
    const propertyId = loadReservationPropertyId(resId);
    if (!propertyId) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }
    assertPropertyAccess(user, propertyId);

    const summary = getHostCheckinSummary(getDb(), resId, user.email);
    if (!summary) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }
    const res = NextResponse.json(summary);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (error) {
    if (error instanceof CheckinNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof CheckinHttpError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { id } = await ctx.params;
    const resId = Number(id);
    if (!Number.isInteger(resId) || resId <= 0) {
      return NextResponse.json({ error: 'Invalid reservation ID' }, { status: 400 });
    }
    const propertyId = loadReservationPropertyId(resId);
    if (!propertyId) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }
    assertPropertyAccess(user, propertyId);

    const body = (await request.json().catch(() => null)) as {
      action?: 'generate_link' | 'rotate_link' | 'verify' | 'update_guests';
      guests?: HostGuestEditInput[];
    } | null;

    const db = getDb();
    switch (body?.action) {
      case 'generate_link': {
        const info = ensureCheckinTokenForReservation(db, resId);
        if (!info) {
          return NextResponse.json(
            { error: 'Check-in links can only be generated for confirmed reservations.' },
            { status: 400 }
          );
        }
        break;
      }
      case 'rotate_link': {
        const info = rotateCheckinTokenForReservation(db, resId, user.email);
        if (!info) {
          return NextResponse.json(
            { error: 'Check-in links can only be rotated for confirmed reservations.' },
            { status: 400 }
          );
        }
        break;
      }
      case 'verify': {
        verifyCheckinSubmission(db, resId, user.email);
        emitAppEvent({ type: 'reservation_updated', reservationId: resId, propertyId });
        break;
      }
      case 'update_guests': {
        updateHostCheckinGuests(db, resId, body.guests || [], user.email, { actorRole: user.role });
        emitAppEvent({ type: 'reservation_updated', reservationId: resId, propertyId });
        break;
      }
      default:
        return NextResponse.json({ error: 'Invalid action.' }, { status: 400 });
    }

    const updated = getHostCheckinSummary(db, resId);
    const res = NextResponse.json(updated);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (error) {
    if (error instanceof CheckinNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof CheckinHttpError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    return apiErrorResponse(error);
  }
}
