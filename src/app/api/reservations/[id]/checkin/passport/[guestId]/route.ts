import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb, recordAudit } from '@/lib/db';
import { assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import { getHostPassportFileMeta } from '@/lib/services/checkin';
import { CheckinNotConfiguredError } from '@/lib/services/checkin-crypto';
import { createR2Client } from '@/lib/services/r2-client';

const INLINE_SAFE_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Authenticated host passport viewer/download proxy.
 * Streams directly from private Cloudflare R2 without writing to VM disk.
 * SECURITY: Images may render inline with sandbox CSP + nosniff; PDFs ALWAYS force
 * Content-Disposition: attachment + sandbox CSP so untrusted PDF JS can never execute in Ops.
 */
export async function GET(
  _request: Request,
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

    const r2 = createR2Client();
    const upstream = await r2.getObjectStream(meta.r2Key);
    if (!upstream.body) {
      return NextResponse.json({ error: 'Passport file unavailable' }, { status: 502 });
    }

    recordAudit(db, user.email, 'checkin_passport_viewed', 'reservation', resId, null, {
      submissionId: meta.submissionId,
      guestId: gId,
      mime: meta.mime,
    });

    const disposition = INLINE_SAFE_IMAGE_MIMES.has(meta.mime)
      ? `inline; filename="${meta.fileName}"`
      : `attachment; filename="${meta.fileName}"`;

    return new NextResponse(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': meta.mime,
        'Content-Disposition': disposition,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
      },
    });
  } catch (error) {
    if (error instanceof CheckinNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    return apiErrorResponse(error);
  }
}
