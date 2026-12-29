import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { CheckinHttpError, getPublicCheckinSession } from '@/lib/services/checkin';
import {
  CheckinNotConfiguredError,
  getCheckinSessionCookieName,
  verifyCheckinSessionCookie,
} from '@/lib/services/checkin-crypto';

export async function GET(req: NextRequest) {
  try {
    const cookieVal = req.cookies.get(getCheckinSessionCookieName())?.value;
    const session = verifyCheckinSessionCookie(cookieVal);
    if (!session) {
      return NextResponse.json({ error: 'No active check-in session.' }, { status: 401 });
    }

    const db = getDb();
    const data = getPublicCheckinSession(db, session.rid, session.ver);
    const res = NextResponse.json(data);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (err) {
    if (err instanceof CheckinNotConfiguredError) {
      return NextResponse.json({ error: 'Check-in service is currently unavailable.' }, { status: 503 });
    }
    if (err instanceof CheckinHttpError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    return NextResponse.json({ error: 'Unexpected error.' }, { status: 500 });
  }
}
