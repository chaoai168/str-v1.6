import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import {
  CheckinHttpError,
  exchangeCheckinToken,
  exchangeReservationLookup,
  exchangeShortCode,
} from '@/lib/services/checkin';
import {
  assertPublicCheckinCsrf,
  buildCheckinSessionCookieOptions,
  CheckinCsrfError,
  CheckinNotConfiguredError,
  hashClientIp,
  signCheckinSessionCookie,
} from '@/lib/services/checkin-crypto';

function getClientIp(req: NextRequest): string {
  const cfIp = req.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return '127.0.0.1';
}

export async function POST(req: NextRequest) {
  try {
    assertPublicCheckinCsrf(req);

    const body = (await req.json().catch(() => null)) as {
      token?: string;
      reservationNo?: string;
      code?: string;
      checkinDate?: string;
    } | null;

    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }

    const db = getDb();
    let result: { reservationId: number; tokenVersion: number };

    if (typeof body.token === 'string' && body.token.trim()) {
      result = exchangeCheckinToken(db, body.token);
    } else if (typeof body.reservationNo === 'string' && typeof body.checkinDate === 'string') {
      const ipKey = hashClientIp(getClientIp(req));
      result = exchangeReservationLookup(db, body.reservationNo, body.checkinDate, ipKey);
    } else if (typeof body.code === 'string' && typeof body.checkinDate === 'string') {
      const ipKey = hashClientIp(getClientIp(req));
      result = exchangeShortCode(db, body.code, body.checkinDate, ipKey);
    } else {
      return NextResponse.json(
        { error: 'Provide either token or reservationNo + checkinDate.' },
        { status: 400 }
      );
    }

    const signedCookie = signCheckinSessionCookie(result.reservationId, result.tokenVersion);
    const cookieOpts = buildCheckinSessionCookieOptions();
    const res = NextResponse.json({ ok: true });
    res.headers.set('Cache-Control', 'no-store');
    res.cookies.set(cookieOpts.name, signedCookie, {
      httpOnly: cookieOpts.httpOnly,
      secure: cookieOpts.secure,
      sameSite: cookieOpts.sameSite,
      path: cookieOpts.path,
      maxAge: cookieOpts.maxAge,
    });
    return res;
  } catch (err) {
    if (err instanceof CheckinNotConfiguredError) {
      return NextResponse.json({ error: 'Check-in service is currently unavailable.' }, { status: 503 });
    }
    if (err instanceof CheckinCsrfError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof CheckinHttpError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    return NextResponse.json({ error: 'Unexpected error.' }, { status: 500 });
  }
}
