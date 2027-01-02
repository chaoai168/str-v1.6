import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { enqueueReservationAiDraft } from '@/lib/services/ai-draft-jobs';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import type { MessageLang } from '@/lib/types';

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await ctx.params;
    const resId = Number(id);
    const body = (await request.json().catch(() => ({}))) as {
      language?: MessageLang;
      instruction?: string;
    };

    const db = getDb();
    const enqueued = enqueueReservationAiDraft(db, user, resId, {
      language: body.language,
      instruction: body.instruction,
    });

    if (!enqueued) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }

    // Return immediately (202 Accepted) so the client gets instant confirmation
    // and the AI draft runs to completion in the background regardless of tab switches or refreshes.
    return NextResponse.json(
      {
        accepted: true,
        deduplicated: enqueued.deduplicated,
        job: enqueued.job,
      },
      { status: 202 }
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
