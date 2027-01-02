import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import { executeSendMessage } from '@/lib/services/reservations';
import type { DraftOrigin, MessageLang } from '@/lib/types';

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await ctx.params;
    const resId = Number(id);
    const body = (await request.json()) as {
      body?: string;
      bodyJa?: string | null;
      language?: MessageLang;
      templateKey?: string | null;
      origin?: DraftOrigin;
      idempotencyKey?: string;
    };

    if (!body.body || !body.body.trim()) {
      return NextResponse.json({ error: 'Message body cannot be empty' }, { status: 400 });
    }

    const result = await executeSendMessage(getDb(), user, {
      reservationId: resId,
      body: body.body,
      bodyJa: body.bodyJa ?? null,
      language: body.language || 'en',
      templateKey: body.templateKey ?? null,
      origin: body.origin || 'manual',
      idempotencyKey: body.idempotencyKey || crypto.randomUUID(),
    });

    return NextResponse.json(result);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
