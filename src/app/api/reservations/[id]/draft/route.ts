import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { saveReservationDraft } from '@/lib/services/reservations';
import type { DraftOrigin, MessageLang } from '@/lib/types';

export async function PUT(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await ctx.params;
    const resId = Number(id);
    const body = (await request.json()) as {
      templateKey?: string | null;
      origin?: DraftOrigin;
      templateHash?: string | null;
      language?: MessageLang;
      body?: string;
      bodyJa?: string | null;
    };
    if (typeof body.body !== 'string') {
      return NextResponse.json({ error: 'Draft body is required' }, { status: 400 });
    }
    const saved = saveReservationDraft(getDb(), user, resId, {
      templateKey: body.templateKey ?? null,
      origin: body.origin || 'manual',
      templateHash: body.templateHash ?? null,
      language: body.language || 'en',
      body: body.body,
      bodyJa: body.bodyJa ?? null,
    });
    return NextResponse.json({ draft: saved });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
