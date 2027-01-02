import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { renderReservationTemplate } from '@/lib/services/reservations';
import type { MessageLang } from '@/lib/types';

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await ctx.params;
    const resId = Number(id);
    const body = (await request.json()) as { templateKey?: string; language?: MessageLang };
    if (!body.templateKey) {
      return NextResponse.json({ error: 'templateKey is required' }, { status: 400 });
    }
    const rendered = renderReservationTemplate(getDb(), user, resId, body.templateKey, body.language || 'en');
    if (!rendered) {
      return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    }
    return NextResponse.json(rendered);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
