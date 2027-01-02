import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, assertPropertyAccess, requireRequestUser } from '@/lib/services/auth';
import { emitAppEvent } from '@/lib/services/events';
import { scheduleInstantMirrorUpdate } from '@/lib/services/mirror';
import { reRenderStagedDraftsForScope } from '@/lib/services/staging';
import { deletePropertyTemplateOverride, upsertTemplate } from '@/lib/services/templates';
import { TEMPLATE_KEYS, type MessageLang, type TemplateKey } from '@/lib/types';

export async function GET() {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();

    const properties =
      user.role === 'owner'
        ? db.prepare('SELECT id, code, name_en, name_ja, region FROM properties WHERE active = 1 ORDER BY region, code').all()
        : user.allowedPropertyIds.length
          ? db
              .prepare(
                `SELECT id, code, name_en, name_ja, region FROM properties
                 WHERE active = 1 AND id IN (${user.allowedPropertyIds.map(() => '?').join(',')})
                 ORDER BY region, code`
              )
              .all(...user.allowedPropertyIds)
          : [];

    const templates =
      user.role === 'owner'
        ? db.prepare('SELECT * FROM templates ORDER BY scope, property_id, template_key, language').all()
        : user.allowedPropertyIds.length
          ? db
              .prepare(
                `SELECT * FROM templates
                 WHERE scope = 'global' OR property_id IN (${user.allowedPropertyIds.map(() => '?').join(',')})
                 ORDER BY scope, property_id, template_key, language`
              )
              .all(...user.allowedPropertyIds)
          : db.prepare(`SELECT * FROM templates WHERE scope = 'global' ORDER BY template_key, language`).all();

    return NextResponse.json({
      templateKeys: TEMPLATE_KEYS,
      properties,
      templates,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const body = (await request.json()) as {
      scope?: 'global' | 'property';
      propertyId?: number | null;
      templateKey?: TemplateKey;
      language?: MessageLang;
      timingRule?: string;
      body?: string;
    };

    if (!body.scope || !body.templateKey || !body.language || typeof body.body !== 'string') {
      return NextResponse.json({ error: 'scope, templateKey, language, and body are required' }, { status: 400 });
    }
    if (body.scope === 'global') {
      assertOwner(user);
    } else if (body.propertyId) {
      assertPropertyAccess(user, body.propertyId);
    } else {
      return NextResponse.json({ error: 'propertyId required for property override' }, { status: 400 });
    }

    const db = getDb();
    const saved = upsertTemplate(
      db,
      {
        scope: body.scope,
        propertyId: body.scope === 'global' ? null : body.propertyId ?? null,
        templateKey: body.templateKey,
        language: body.language,
        timingRule: body.timingRule || 'Manual',
        body: body.body,
      },
      user.email
    );
    const rerendered = reRenderStagedDraftsForScope(
      db,
      {
        propertyId: saved.property_id,
        templateKey: saved.template_key,
        language: saved.language,
      },
      user.email
    );
    emitAppEvent({ type: 'template_updated', propertyId: saved.property_id ?? undefined });
    scheduleInstantMirrorUpdate(db);
    return NextResponse.json({ template: saved, rerendered });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { searchParams } = new URL(request.url);
    const propertyId = Number(searchParams.get('propertyId'));
    const templateKey = searchParams.get('templateKey') as TemplateKey | null;
    const rawLang = searchParams.get('language');
    const language = (!rawLang || rawLang === 'all' ? 'all' : rawLang) as MessageLang | 'all';

    if (!Number.isInteger(propertyId) || !templateKey) {
      return NextResponse.json({ error: 'propertyId and templateKey are required' }, { status: 400 });
    }
    assertPropertyAccess(user, propertyId);

    const db = getDb();
    const deleted = deletePropertyTemplateOverride(db, propertyId, templateKey, language, user.email);
    const rerendered = reRenderStagedDraftsForScope(
      db,
      {
        propertyId,
        templateKey,
        language,
      },
      user.email
    );
    emitAppEvent({ type: 'template_updated', propertyId });
    scheduleInstantMirrorUpdate(db);
    return NextResponse.json({ deleted, rerendered });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
