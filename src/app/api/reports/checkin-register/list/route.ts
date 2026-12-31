import { NextRequest, NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import { CheckinHttpError } from '@/lib/services/checkin';
import {
  listAllReservationsRegister,
  type RegisterCheckinStatus,
  type RegisterScope,
} from '@/lib/services/register';

const VALID_CHECKIN_STATUSES = new Set(['all', 'verified', 'submitted', 'none', 'purged']);

export async function GET(req: NextRequest) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const sp = req.nextUrl.searchParams;
    const propParam = sp.get('propertyId');
    let propertyId: number | null = null;
    if (propParam && propParam.trim()) {
      const parsed = Number(propParam);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return NextResponse.json({ error: 'Invalid propertyId' }, { status: 400 });
      }
      assertPropertyAccess(user, parsed);
      propertyId = parsed;
    }

    const fromRaw = sp.get('from');
    const toRaw = sp.get('to');
    const fromDate = fromRaw && /^\d{4}-\d{2}-\d{2}$/.test(fromRaw) ? fromRaw : null;
    const toDate = toRaw && /^\d{4}-\d{2}-\d{2}$/.test(toRaw) ? toRaw : null;

    const scope: RegisterScope = sp.get('scope') === 'past' ? 'past' : 'all';
    const rawCheckinStatus = sp.get('checkinStatus') || sp.get('status') || 'all';
    const checkinStatus = (
      VALID_CHECKIN_STATUSES.has(rawCheckinStatus) ? rawCheckinStatus : 'all'
    ) as 'all' | RegisterCheckinStatus;

    const q = sp.get('q') || '';
    const page = Math.max(1, Math.floor(Number(sp.get('page')) || 1));
    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(sp.get('pageSize')) || 50)));

    const result = listAllReservationsRegister(getDb(), {
      actorRole: user.role,
      allowedPropertyIds: user.role === 'owner' ? null : user.allowedPropertyIds,
      propertyId,
      fromDate,
      toDate,
      scope,
      checkinStatus,
      q,
      page,
      pageSize,
    });

    const res = NextResponse.json(result);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (error) {
    if (error instanceof CheckinHttpError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    return apiErrorResponse(error);
  }
}
