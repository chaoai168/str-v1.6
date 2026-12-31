import { NextRequest, NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import { getHostPassportFileMeta } from '@/lib/services/checkin';
import { CheckinNotConfiguredError } from '@/lib/services/checkin-crypto';
import { streamPassportResponse } from '@/lib/services/checkin-passport-stream';

export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ id: string; guestId: string }> }
) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { id, guestId } = await ctx.params;
    const resId = Number(id);
    const gId = Number(guestId);
    if (!Number.isInteger(resId) || resId <= 0 || !Number.isInteger(gId) || gId <= 0) {
      return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
    }

    const db = getDb();
    const resRow = db
      .prepare('SELECT property_id FROM reservations WHERE id = ?')
      .get(resId) as { property_id: number } | undefined;
    if (!resRow) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }
    assertPropertyAccess(user, resRow.property_id);

    const meta = getHostPassportFileMeta(db, resId, gId);
    if (!meta) {
      return NextResponse.json({ error: 'Passport file not found' }, { status: 404 });
    }

    const forceDownload = request.nextUrl.searchParams.get('download') === '1';
    return await streamPassportResponse({
      db,
      actorEmail: user.email,
      entityType: 'reservation',
      entityId: resId,
      submissionId: meta.submissionId,
      guestId: gId,
      r2Key: meta.r2Key,
      mime: meta.mime,
      fileName: meta.fileName,
      forceDownload,
    });
  } catch (error) {
    if (error instanceof CheckinNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    return apiErrorResponse(error);
  }
}
