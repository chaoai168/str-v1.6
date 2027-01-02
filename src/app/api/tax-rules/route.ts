import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, requireRequestUser } from '@/lib/services/auth';
import { getTaxRules, saveTaxRule } from '@/lib/services/reports';

export async function GET() {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    assertOwner(user);
    return NextResponse.json({ rules: getTaxRules(getDb()) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const owner = await requireRequestUser();
    assertOwner(owner);
    const body = (await request.json()) as {
      id?: number;
      jurisdiction?: string;
      scope_region?: string;
      tier_label?: string;
      min_nightly_jpy?: number;
      max_nightly_jpy?: number | null;
      tax_per_person_night?: number;
      effective_from?: string;
      active?: number;
      note?: string | null;
    };
    if (!body.jurisdiction || !body.tier_label || body.tax_per_person_night === undefined) {
      return NextResponse.json({ error: 'jurisdiction, tier_label, and tax_per_person_night are required' }, { status: 400 });
    }
    const saved = saveTaxRule(getDb(), owner.email, {
      id: body.id,
      jurisdiction: body.jurisdiction,
      scope_region: body.scope_region || 'ALL',
      tier_label: body.tier_label,
      min_nightly_jpy: Number(body.min_nightly_jpy || 0),
      max_nightly_jpy: body.max_nightly_jpy === null || body.max_nightly_jpy === undefined ? null : Number(body.max_nightly_jpy),
      tax_per_person_night: Number(body.tax_per_person_night),
      effective_from: body.effective_from || '2026-04-01',
      active: body.active ?? 1,
      note: body.note ?? null,
    });
    return NextResponse.json({ rule: saved, rules: getTaxRules(getDb()) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const owner = await requireRequestUser();
    assertOwner(owner);
    const { searchParams } = new URL(request.url);
    const id = Number(searchParams.get('id'));
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    const db = getDb();
    db.prepare('DELETE FROM tax_rules WHERE id = ?').run(id);
    return NextResponse.json({ deleted: true, rules: getTaxRules(db) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
