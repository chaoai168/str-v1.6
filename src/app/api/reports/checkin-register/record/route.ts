import { NextRequest, NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { requireRequestUser } from '@/lib/services/auth';
import { CheckinHttpError } from '@/lib/services/checkin';
import { getRegisterRecordDetail } from '@/lib/services/register';

export async function GET(req: NextRequest) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const sp = req.nextUrl.searchParams;
    const key = sp.get('key');
    if (!key) {
      return NextResponse.json({ error: 'Missing required key parameter (res:<id> or sub:<id>).' }, { status: 400 });
    }

    const detail = getRegisterRecordDetail(getDb(), key, user.email, {
      actorRole: user.role,
      allowedPropertyIds: user.role === 'owner' ? null : user.allowedPropertyIds,
    });
    if (!detail) {
      return NextResponse.json({ error: 'Record not found' }, { status: 404 });
    }

    const res = NextResponse.json(detail);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (error) {
    if (error instanceof CheckinHttpError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    return apiErrorResponse(error);
  }
}
