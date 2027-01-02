import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, requireRequestUser } from '@/lib/services/auth';
import type { UserSessionInfo } from '@/lib/types';
import {
  getDatePricingDetail,
  getPricingWorkspace,
  getPropertyEconomicsList,
  submitPriceDecision,
  updatePropertyEconomics,
} from '@/lib/services/pricing';
import {
  getPricingOverviewV2,
  getPricingWorkspaceV2,
  ingestCompetitorRefresh,
  pushCalendarEditsV2,
  readCompRefreshStatus,
  readCompRunnerState,
  updateCompRefreshStatus,
  type CompRefreshStatusV2,
} from '@/lib/services/pricing-v2';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const mode = searchParams.get('mode');

    if (mode === 'comp_runner_state') {
      const internalUser = verifyInternalCompToken(request);
      if (!internalUser) {
        const sessionUser = await requireRequestUser();
        if (sessionUser.role !== 'owner') {
          return NextResponse.json({ error: 'Owner role required' }, { status: 403 });
        }
      }
      return NextResponse.json(readCompRunnerState(getDb()));
    }

    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();

    if (mode === 'comp_status') {
      return NextResponse.json({ status: readCompRefreshStatus(db) });
    }

    if (mode === 'overview') {
      const data = getPricingOverviewV2(db, user);
      return NextResponse.json(data);
    }

    if (mode === 'v2') {
      const groupId = searchParams.get('group') || undefined;
      const data = getPricingWorkspaceV2(db, user, groupId);
      return NextResponse.json(data);
    }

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

function verifyInternalCompToken(request: Request): UserSessionInfo | null {
  const token = request.headers.get('x-internal-comp-token') || '';
  const expected = process.env.STR_SESSION_SECRET || process.env.BEDS24_REFRESH_TOKEN || '';
  if (!token || !expected) return null;
  const host = (request.headers.get('host') || '').toLowerCase();
  if (!host.startsWith('127.0.0.1:') && !host.startsWith('localhost:')) return null;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return {
    id: 1,
    email: 'comp-runner@str.local',
    name: 'Comp Runner',
    role: 'owner',
    uiLang: 'en',
    canPostPrices: true,
    allowedPropertyIds: [],
  };
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      propertyId?: number;
      startDate?: string;
      endDate?: string;
      action?: 'post' | 'keep' | 'edit_final' | 'push_v2' | 'ingest_comps' | 'report_comp_progress' | 'request_comp_refresh';
      priceJpy?: number;
      note?: string;
      edits?: Array<{ propertyId: number; date: string; priceJpy: number }>;
      propertyCode?: string;
      slot?: number;
      cleaningFee?: number | null;
      quotes?: Array<{ date: string; nightRate: number | null; cleaningFee?: number | null; minNights?: number | null }>;
      availability?: Array<{ date: string; available: boolean }>;
      progress?: Partial<CompRefreshStatusV2>;
    };

    const internalUser =
      body.action === 'report_comp_progress' || body.action === 'ingest_comps'
        ? verifyInternalCompToken(request)
        : null;
    const user = internalUser ?? (await requireRequestUser());
    assertNotCleaner(user);

    if (body.action === 'report_comp_progress') {
      const status = updateCompRefreshStatus(getDb(), user, body.progress || {});
      return NextResponse.json({ status });
    }

    if (body.action === 'request_comp_refresh') {
      const db = getDb();
      const cur = readCompRefreshStatus(db);
      const nowIso = new Date().toISOString();
      const status = updateCompRefreshStatus(db, user, {
        state: cur.state === 'running' ? 'running' : 'queued',
        manualRequestedAt: nowIso,
        updatedAt: nowIso,
      });
      return NextResponse.json({ status });
    }

    if (body.action === 'push_v2') {
      const result = await pushCalendarEditsV2(getDb(), user, body.edits || []);
      return NextResponse.json(result);
    }

    if (body.action === 'ingest_comps') {
      if (!body.propertyCode || !body.slot) {
        return NextResponse.json({ error: 'propertyCode and slot are required' }, { status: 400 });
      }
      const result = ingestCompetitorRefresh(getDb(), user, {
        propertyCode: body.propertyCode,
        slot: Number(body.slot),
        cleaningFee: body.cleaningFee,
        quotes: body.quotes,
        availability: body.availability,
      });
      return NextResponse.json(result);
    }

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
    assertNotCleaner(user);
    assertOwner(user);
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
