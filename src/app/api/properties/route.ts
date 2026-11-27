import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb, recordAudit } from '@/lib/db';
import { assertOwner, requireRequestUser } from '@/lib/services/auth';
import { scheduleInstantMirrorUpdate } from '@/lib/services/mirror';
import type { PropertyRecord } from '@/lib/types';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function GET() {
  try {
    const user = await requireRequestUser();
    const db = getDb();
    const rows = (
      user.role === 'owner'
        ? db.prepare('SELECT * FROM properties WHERE active = 1 ORDER BY region, name_en').all()
        : user.allowedPropertyIds.length
          ? db
              .prepare(
                `SELECT * FROM properties WHERE active = 1 AND id IN (${user.allowedPropertyIds.map(() => '?').join(',')}) ORDER BY region, name_en`
              )
              .all(...user.allowedPropertyIds)
          : []
    ) as unknown as PropertyRecord[];

    return NextResponse.json({
      properties: rows.map((p) => {
        let variables: Record<string, string> = {};
        try {
          variables = JSON.parse(p.variables_json || '{}');
        } catch {
          variables = {};
        }
        return {
          id: p.id,
          code: p.code,
          name_en: p.name_en,
          name_ja: p.name_ja,
          region: p.region,
          checkin_time: p.checkin_time,
          checkout_time: p.checkout_time,
          variables,
        };
      }),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireRequestUser();
    assertOwner(user);
    const body = (await request.json()) as {
      propertyId?: number;
      checkin_time?: string;
      checkout_time?: string;
      variables?: Record<string, string>;
    };

    if (!body.propertyId || !Number.isInteger(body.propertyId)) {
      return NextResponse.json({ error: 'propertyId is required' }, { status: 400 });
    }
    if (body.checkin_time !== undefined && !TIME_RE.test(body.checkin_time)) {
      return NextResponse.json({ error: 'Check-in time must be HH:mm (e.g. 15:00)' }, { status: 400 });
    }
    if (body.checkout_time !== undefined && !TIME_RE.test(body.checkout_time)) {
      return NextResponse.json({ error: 'Check-out time must be HH:mm (e.g. 10:00)' }, { status: 400 });
    }

    const cleanVars: Record<string, string> = {};
    if (body.variables && typeof body.variables === 'object') {
      for (const [k, raw] of Object.entries(body.variables)) {
        const key = k.trim();
        if (!/^[a-zA-Z0-9_-]{1,60}$/.test(key)) {
          return NextResponse.json({ error: `Invalid variable key: ${key}` }, { status: 400 });
        }
        const val = String(raw ?? '').trim();
        if (val.length > 2000) {
          return NextResponse.json({ error: `Variable ${key} exceeds 2000 characters` }, { status: 400 });
        }
        // Numeric bounds guardrail for cost / fee fields
        if (/^(act_clean|cleaning_fee|mgmt_fee_pct|commission_pct)$/i.test(key) && val !== '') {
          const num = Number(val);
          if (!Number.isFinite(num) || num < 0 || num > 500000) {
            return NextResponse.json({ error: `${key} must be a valid number between 0 and 500,000` }, { status: 400 });
          }
        }
        if (val !== '') cleanVars[key] = val;
      }
    }

    const db = getDb();
    const before = db.prepare('SELECT * FROM properties WHERE id = ?').get(body.propertyId) as
      | PropertyRecord
      | undefined;
    if (!before) {
      return NextResponse.json({ error: 'Property not found' }, { status: 404 });
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE properties
       SET checkin_time = ?, checkout_time = ?, variables_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      body.checkin_time || before.checkin_time,
      body.checkout_time || before.checkout_time,
      JSON.stringify(cleanVars),
      now,
      body.propertyId
    );

    recordAudit(db, user.email, 'update_m_var', 'property', body.propertyId, null, {
      checkin_time: body.checkin_time || before.checkin_time,
      checkout_time: body.checkout_time || before.checkout_time,
      keyCount: Object.keys(cleanVars).length,
    });
    scheduleInstantMirrorUpdate(db);

    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
