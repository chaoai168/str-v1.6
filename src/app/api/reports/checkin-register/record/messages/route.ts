import { NextRequest, NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { requireRequestUser } from '@/lib/services/auth';
import { CheckinHttpError } from '@/lib/services/checkin';
import { getRegisterRecordMessages } from '@/lib/services/register';

export async function GET(req: NextRequest) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const rawId = req.nextUrl.searchParams.get('reservationId');
    const resId = Number(rawId);
    if (!Number.isInteger(resId) || resId <= 0) {
      return NextResponse.json({ error: 'Invalid reservationId' }, { status: 400 });
    }

    const messages = getRegisterRecordMessages(getDb(), resId, user.email, {
      actorRole: user.role,
      allowedPropertyIds: user.role === 'owner' ? null : user.allowedPropertyIds,
    });
    if (!messages) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }

    const res = NextResponse.json({ messages });
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (error) {
    if (error instanceof CheckinHttpError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    return apiErrorResponse(error);
  }
}
