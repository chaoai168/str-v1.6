import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { requireRequestUser } from '@/lib/services/auth';
import {
  getDatePricingDetail,
  getPricingWorkspace,
  getPropertyEconomicsList,
  submitPriceDecision,
  updatePropertyEconomics,
} from '@/lib/services/pricing';

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser();
    const db = getDb();
    const { searchParams } = new URL(request.url);

    // Optional single-date cell drilldown (Comp Breakdown + YoY + Floors + Recent Decisions)
    const detailProp = searchParams.get('propertyId');
    const detailDate = searchParams.get('date');
    if (detailProp && detailDate) {
      const detail = getDatePricingDetail(db, user, Number(detailProp), detailDate);
      return NextResponse.json({ detail });
    }

    if (searchParams.get('mode') === 'economics') {
      const econ = getPropertyEconomicsList(db, user);
      const comps = db
        .prepare('SELECT property_id, slot, name, airbnb_url, booking_url, rationale FROM competitors WHERE active = 1 ORDER BY property_id, slot')
        .all();
      return NextResponse.json({ economics: econ, competitors: comps });
    }

    const startDate = searchParams.get('startDate') || undefined;
    const calendarDays = searchParams.get('days') ? Number(searchParams.get('days')) : 30;
    const region = searchParams.get('region') || undefined;
    const data = getPricingWorkspace(db, user, { startDate, calendarDays, region });
    return NextResponse.json(data);
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    const body = (await request.json()) as {
      propertyId?: number;
      startDate?: string;
      endDate?: string;
      action?: 'post' | 'keep' | 'edit_final';
      priceJpy?: number;
      note?: string;
    };

    if (!body.propertyId || !body.startDate || !body.endDate || !body.action) {
      return NextResponse.json({ error: 'propertyId, startDate, endDate, and action are required' }, { status: 400 });
    }

    const result = submitPriceDecision(getDb(), user, {
      propertyId: Number(body.propertyId),
      startDate: body.startDate,
      endDate: body.endDate,
      action: body.action,
      priceJpy: body.priceJpy,
      note: body.note,
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireRequestUser();
    const body = (await request.json()) as {
      propertyId?: number;
      capacity?: number;
      base_guests?: number;
      base_rate_b24?: number;
      extra_guest_fee?: number;
      clean_cost?: number;
      mgmt_fee_pct?: number;
      utilities_per_night?: number;
      floor_40?: number;
      floor_50?: number;
      soft_ceiling?: number;
      fixed_monthly_cost?: number;
      recalc_floors?: boolean;
    };
    if (!body.propertyId) {
      return NextResponse.json({ error: 'propertyId is required' }, { status: 400 });
    }
    const updated = updatePropertyEconomics(getDb(), user, Number(body.propertyId), body);
    return NextResponse.json({ economics: updated });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
