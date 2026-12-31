import { NextRequest, NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb, recordAudit } from '@/lib/db';
import { assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import { exportStatutoryRegisterCsv } from '@/lib/services/checkin';
import { CheckinNotConfiguredError, todayJstDate } from '@/lib/services/checkin-crypto';

export async function GET(req: NextRequest) {
  try {
    const user = await requireRequestUser();
    if (user.role === 'cleaner') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const url = req.nextUrl;
    const propParam = url.searchParams.get('propertyId');
    const fromDate = url.searchParams.get('from');
    const toDate = url.searchParams.get('to');
    const rawStatus = url.searchParams.get('status');
    const status = rawStatus === 'submitted' || rawStatus === 'verified' ? rawStatus : null;

    let propertyId: number | null = null;
    if (propParam && propParam.trim()) {
      const parsed = Number(propParam);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return NextResponse.json({ error: 'Invalid propertyId' }, { status: 400 });
      }
      assertPropertyAccess(user, parsed);
      propertyId = parsed;
    }

    const db = getDb();
    const csv = exportStatutoryRegisterCsv(db, {
      propertyId,
      fromDate: fromDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate) ? fromDate : null,
      toDate: toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? toDate : null,
      status,
      allowedPropertyIds: user.role === 'owner' ? null : user.allowedPropertyIds,
    });

    recordAudit(db, user.email, 'checkin_register_exported', 'report', propertyId || 0, null, {
      propertyId,
      fromDate,
      toDate,
      status,
    });

    const filename = `statutory-guest-register-${todayJstDate()}.csv`;
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof CheckinNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    return apiErrorResponse(error);
  }
}
