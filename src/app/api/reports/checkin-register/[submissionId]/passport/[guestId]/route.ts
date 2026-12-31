import { NextRequest, NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { requireRequestUser } from '@/lib/services/auth';
import { CheckinHttpError, getHostPassportFileMetaBySubmission } from '@/lib/services/checkin';
import { CheckinNotConfiguredError } from '@/lib/services/checkin-crypto';
import { streamPassportResponse } from '@/lib/services/checkin-passport-stream';

export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ submissionId: string; guestId: string }> }
) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { submissionId, guestId } = await ctx.params;
    const subId = Number(submissionId);
    const gId = Number(guestId);
    if (!Number.isInteger(subId) || subId <= 0 || !Number.isInteger(gId) || gId <= 0) {
      return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
    }

    const db = getDb();
    const meta = getHostPassportFileMetaBySubmission(db, subId, gId, {
      actorRole: user.role,
      allowedPropertyIds: user.role === 'owner' ? null : user.allowedPropertyIds,
    });
    if (!meta) {
      return NextResponse.json({ error: 'Passport file not found' }, { status: 404 });
    }

    const forceDownload = request.nextUrl.searchParams.get('download') === '1';
    return await streamPassportResponse({
      db,
      actorEmail: user.email,
      entityType: meta.reservationId ? 'reservation' : 'checkin_submission',
      entityId: meta.reservationId ?? meta.submissionId,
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
    if (error instanceof CheckinHttpError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    return apiErrorResponse(error);
  }
}
