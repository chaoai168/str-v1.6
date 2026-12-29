import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import {
  CheckinHttpError,
  submitGuestCheckin,
  type SubmitCheckinPayload,
} from '@/lib/services/checkin';
import {
  assertPublicCheckinCsrf,
  CheckinCsrfError,
  CheckinNotConfiguredError,
  getCheckinSessionCookieName,
  hashClientIp,
  verifyCheckinSessionCookie,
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

    const cookieVal = req.cookies.get(getCheckinSessionCookieName())?.value;
    const session = verifyCheckinSessionCookie(cookieVal);
    if (!session) {
      return NextResponse.json({ error: 'No active check-in session.' }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as SubmitCheckinPayload | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }

    const db = getDb();
    const ipHash = hashClientIp(getClientIp(req));
    const result = await submitGuestCheckin(db, session.rid, session.ver, body, { ipHash });

    const res = NextResponse.json({ ok: true, ...result });
    res.headers.set('Cache-Control', 'no-store');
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
