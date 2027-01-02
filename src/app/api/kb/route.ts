import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { parsePropertySpecsJson } from '@/lib/property-specs';
import { assertNotCleaner, assertOwner, assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import {
  createKbEntry,
  listBootstrapQuestions,
  listKbEntriesForUser,
  listPendingKbProposals,
  updateKbEntry,
} from '@/lib/services/kb';
import type { KbCategory, KbScope } from '@/lib/types';

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const scope = (searchParams.get('scope') || '') as KbScope | '';
    const propertyIdRaw = searchParams.get('propertyId');
    const propertyId = propertyIdRaw ? Number(propertyIdRaw) : null;
    const category = searchParams.get('category') || '';
    const query = searchParams.get('q') || '';
    const needsReviewOnly = searchParams.get('needsReview') === '1';

    const rawProps = (
      user.role === 'owner'
        ? db
            .prepare(
              'SELECT id, code, name_en, name_ja, region, checkin_time, checkout_time, variables_json, specs_json FROM properties WHERE active = 1 ORDER BY region, name_en'
            )
            .all()
        : user.allowedPropertyIds.length
          ? db
              .prepare(
                `SELECT id, code, name_en, name_ja, region, checkin_time, checkout_time, variables_json, specs_json FROM properties
                 WHERE active = 1 AND id IN (${user.allowedPropertyIds.map(() => '?').join(',')})
                 ORDER BY region, name_en`
              )
              .all(...user.allowedPropertyIds)
          : []
    ) as Array<{
      id: number;
      code: string;
      name_en: string;
      name_ja: string;
      region: string;
      checkin_time: string;
      checkout_time: string;
      variables_json: string;
      specs_json?: string;
    }>;

    // Count real open review items per property (excluding retired dining category)
    const reviewCounts = db
      .prepare(
        `SELECT property_id, COUNT(*) AS c FROM kb_entries WHERE status = 'active' AND category != 'dining' AND needs_review = 1 GROUP BY property_id`
      )
      .all() as Array<{ property_id: number | null; c: number }>;
    const countMap = new Map<number | null, number>(reviewCounts.map((r) => [r.property_id, r.c]));

    const properties = rawProps.map((p) => {
      let vars: Record<string, string> = {};
      try {
        vars = JSON.parse(p.variables_json || '{}');
      } catch {
        vars = {};
      }
      return {
        id: p.id,
        code: p.code,
        name_en: p.name_en,
        name_ja: p.name_ja,
        region: p.region,
        checkin_time: p.checkin_time,
        checkout_time: p.checkout_time,
        needsReviewCount: countMap.get(p.id) || 0,
        specs: parsePropertySpecsJson(p.specs_json, p.code),
        quick: {
          property_name: vars.property_name || p.name_en,
          property_display_name_ja: vars.property_display_name_ja || p.name_ja || p.name_en,
          address_en: vars.address_en || '',
          address_jp: vars.address_jp || '',
          google_maps_url: vars.google_maps_url || '',
          map_code: vars.map_code || '',
          manual_url: vars.manual_url || '',
          map_url: vars.map_url || '',
          wifi_id: vars.wifi_id || '',
          wifi_password: vars.wifi_password || '',
          door_code: vars.door_code || '',
          id_email: vars.id_email || 'id@hokkaidoseasons.com',
          contact_email: vars.contact_email || '',
          parking_en: vars.parking_en || '',
          parking_ja: vars.parking_ja || '',
          'parking_zh-TW': vars['parking_zh-TW'] || '',
          'parking_zh-CN': vars['parking_zh-CN'] || '',
          access_key_en: vars.access_key_en || '',
          access_key_ja: vars.access_key_ja || '',
          'access_key_zh-TW': vars['access_key_zh-TW'] || '',
          'access_key_zh-CN': vars['access_key_zh-CN'] || '',
          co_key_en: vars.co_key_en || '',
          co_key_ja: vars.co_key_ja || '',
          'co_key_zh-TW': vars['co_key_zh-TW'] || '',
          'co_key_zh-CN': vars['co_key_zh-CN'] || '',
        },
      };
    });

    const entries = listKbEntriesForUser(db, user, { scope, propertyId, category, query, needsReviewOnly });
    const proposals = listPendingKbProposals(db, user);
    const bootstrapQuestions = user.role === 'owner' ? listBootstrapQuestions(db) : [];

    return NextResponse.json({
      properties,
      globalReviewCount: countMap.get(null) || 0,
      entries,
      proposals,
      bootstrapQuestions,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const body = (await request.json()) as {
      scope?: KbScope;
      region?: string | null;
      propertyId?: number | null;
      category?: KbCategory;
      question?: string;
      answerEn?: string;
      answerJa?: string | null;
      needsReview?: boolean;
      reviewNote?: string | null;
    };

    if (!body.scope || !body.category || !body.question?.trim() || !body.answerEn?.trim()) {
      return NextResponse.json({ error: 'scope, category, question, and answerEn are required' }, { status: 400 });
    }
    if (body.scope === 'property' && body.propertyId) {
      assertPropertyAccess(user, body.propertyId);
    } else {
      assertOwner(user);
    }

    const entry = createKbEntry(
      getDb(),
      {
        scope: body.scope,
        region: body.region ?? null,
        propertyId: body.propertyId ?? null,
        category: body.category,
        question: body.question,
        answerEn: body.answerEn,
        answerJa: body.answerJa ?? null,
        needsReview: Boolean(body.needsReview),
        reviewNote: body.reviewNote ?? null,
        sourceType: 'manual',
      },
      user.email
    );
    return NextResponse.json({ entry });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const body = (await request.json()) as {
      id?: number;
      category?: KbCategory;
      question?: string;
      answerEn?: string;
      answerJa?: string | null;
      status?: 'active' | 'archived';
      needsReview?: boolean;
      reviewNote?: string | null;
      evidenceStatus?: string;
    };
    if (!body.id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }
    const db = getDb();
    const existing = db
      .prepare('SELECT id, scope, property_id FROM kb_entries WHERE id = ?')
      .get(body.id) as { id: number; scope: string; property_id: number | null } | undefined;
    if (!existing) {
      return NextResponse.json({ error: 'KB entry not found' }, { status: 404 });
    }
    if (existing.scope === 'property' && existing.property_id) {
      assertPropertyAccess(user, existing.property_id);
    } else {
      assertOwner(user);
    }

    const entry = updateKbEntry(db, body.id, body, user.email);
    if (!entry) {
      return NextResponse.json({ error: 'KB entry not found' }, { status: 404 });
    }
    return NextResponse.json({ entry });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
