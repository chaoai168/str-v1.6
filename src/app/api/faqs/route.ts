import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import {
  deleteFaqTemplate,
  listFaqsForProperty,
  renderFaqForReservation,
  upsertFaqTemplate,
} from '@/lib/services/kb';
import type { MessageLang } from '@/lib/types';

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();
    const { searchParams } = new URL(request.url);

    // Optional live render for a specific reservation + faqKey
    const reservationIdRaw = searchParams.get('reservationId');
    const faqKey = searchParams.get('faqKey');
    if (reservationIdRaw && faqKey) {
      const rendered = renderFaqForReservation(
        db,
        user,
        Number(reservationIdRaw),
        faqKey,
        (searchParams.get('language') as MessageLang) || undefined
      );
      if (!rendered) return NextResponse.json({ error: 'FAQ not found' }, { status: 404 });
      return NextResponse.json(rendered);
    }

    const propRaw = searchParams.get('propertyId');
    const propertyId = propRaw && propRaw !== 'global' ? Number(propRaw) : null;
    const language = (searchParams.get('language') || '') as MessageLang | '';
    const includeGlobal = searchParams.get('includeGlobal') === '1' || searchParams.get('includeGlobal') === 'true';

    const faqs = listFaqsForProperty(db, user, propertyId, language, { includeGlobal });
    return NextResponse.json({ faqs });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const body = (await request.json()) as {
      id?: number;
      propertyId?: number | null;
      faqKey?: string;
      title?: string;
      language?: MessageLang;
      body?: string;
      needsReview?: boolean;
      reviewNote?: string | null;
      sortOrder?: number;
    };

    if (!body.faqKey || !body.title || !body.language || typeof body.body !== 'string') {
      return NextResponse.json({ error: 'faqKey, title, language, and body are required' }, { status: 400 });
    }
    const db = getDb();
    if (body.id) {
      const existing = db
        .prepare('SELECT id, property_id FROM faq_templates WHERE id = ?')
        .get(body.id) as { id: number; property_id: number | null } | undefined;
      if (existing) {
        if (existing.property_id) assertPropertyAccess(user, existing.property_id);
        else assertOwner(user);
      }
    }
    if (body.propertyId) {
      assertPropertyAccess(user, body.propertyId);
    } else {
      assertOwner(user);
    }

    const faq = upsertFaqTemplate(
      db,
      {
        id: body.id,
        propertyId: body.propertyId ?? null,
        faqKey: body.faqKey,
        title: body.title,
        language: body.language,
        body: body.body,
        needsReview: body.needsReview,
        reviewNote: body.reviewNote,
        sortOrder: body.sortOrder,
      },
      user.email
    );
    return NextResponse.json({ faq });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { searchParams } = new URL(request.url);
    const id = Number(searchParams.get('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: 'Valid id is required' }, { status: 400 });
    }
    const db = getDb();
    const existing = db
      .prepare('SELECT id, property_id FROM faq_templates WHERE id = ?')
      .get(id) as { id: number; property_id: number | null } | undefined;
    if (!existing) {
      return NextResponse.json({ deleted: false });
    }
    if (existing.property_id) {
      assertPropertyAccess(user, existing.property_id);
    } else {
      assertOwner(user);
    }
    const deleted = deleteFaqTemplate(db, id, user.email);
    return NextResponse.json({ deleted });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
