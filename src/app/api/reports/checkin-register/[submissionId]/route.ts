import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { requireRequestUser } from '@/lib/services/auth';
import {
  CheckinHttpError,
  getHostCheckinSubmissionById,
  type HostGuestEditInput,
  updateHostCheckinGuestsById,
  verifyCheckinSubmissionById,
} from '@/lib/services/checkin';
import { CheckinNotConfiguredError } from '@/lib/services/checkin-crypto';
import { emitAppEvent } from '@/lib/services/events';

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ submissionId: string }> }
) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { submissionId } = await ctx.params;
    const subId = Number(submissionId);
    if (!Number.isInteger(subId) || subId <= 0) {
      return NextResponse.json({ error: 'Invalid submission ID' }, { status: 400 });
    }

    const detail = getHostCheckinSubmissionById(getDb(), subId, user.email, {
      actorRole: user.role,
      allowedPropertyIds: user.role === 'owner' ? null : user.allowedPropertyIds,
    });
    if (!detail) {
      return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    }

    const res = NextResponse.json(detail);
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

export async function POST(
  request: Request,
  ctx: { params: Promise<{ submissionId: string }> }
) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { submissionId } = await ctx.params;
    const subId = Number(submissionId);
    if (!Number.isInteger(subId) || subId <= 0) {
      return NextResponse.json({ error: 'Invalid submission ID' }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as {
      action?: 'verify' | 'update_guests';
      guests?: HostGuestEditInput[];
    } | null;

    const db = getDb();
    const scopeOpts = {
      actorRole: user.role,
      allowedPropertyIds: user.role === 'owner' ? null : user.allowedPropertyIds,
    };

    if (body?.action === 'verify') {
      const result = verifyCheckinSubmissionById(db, subId, user.email, scopeOpts);
      if (result.reservationId && result.propertyId) {
        emitAppEvent({
          type: 'reservation_updated',
          reservationId: result.reservationId,
          propertyId: result.propertyId,
        });
      }
    } else if (body?.action === 'update_guests') {
      const result = updateHostCheckinGuestsById(db, subId, body.guests || [], user.email, scopeOpts);
      if (result.reservationId && result.propertyId) {
        emitAppEvent({
          type: 'reservation_updated',
          reservationId: result.reservationId,
          propertyId: result.propertyId,
        });
      }
    } else {
      return NextResponse.json({ error: 'Invalid action.' }, { status: 400 });
    }

    const updated = getHostCheckinSubmissionById(db, subId, undefined, scopeOpts);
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
