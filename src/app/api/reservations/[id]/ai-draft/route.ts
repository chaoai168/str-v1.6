import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { generateGuestReplyDraft } from '@/lib/services/ai';
import { requireRequestUser } from '@/lib/services/auth';
import { completeJob, createJob, markJobRunning } from '@/lib/services/jobs';
import { getActiveKbForProperty } from '@/lib/services/kb';
import { getReservationDetail } from '@/lib/services/reservations';
import { readSettings } from '@/lib/services/settings';
import type { MessageLang } from '@/lib/types';

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    const { id } = await ctx.params;
    const resId = Number(id);
    const body = (await request.json().catch(() => ({}))) as {
      language?: MessageLang;
      instruction?: string;
    };

    const db = getDb();
    const detail = getReservationDetail(db, user, resId);
    if (!detail) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }

    const settings = readSettings(db);
    const kbEntries = getActiveKbForProperty(db, detail.reservation.property_id, detail.reservation.region);
    const targetLang = body.language || detail.reservation.guest_lang || 'en';

    const { job } = createJob(db, {
      lane: 'fast',
      action: 'ai_draft',
      targetLabel: `${detail.reservation.property_code} · ${detail.reservation.guest_first}`,
      reservationId: resId,
      propertyId: detail.reservation.property_id,
      createdBy: user.email,
    });
    markJobRunning(db, job.id);

    try {
      const result = await generateGuestReplyDraft({
        propertyCode: detail.reservation.property_code,
        propertyName: detail.reservation.property_name_en,
        propertyNameJa: detail.reservation.property_name_ja,
        checkin: detail.reservation.checkin,
        checkout: detail.reservation.checkout,
        guestFirst: detail.reservation.guest_first,
        guestLast: detail.reservation.guest_last,
        language: targetLang,
        instruction: body.instruction,
        thread: detail.messages,
        kbEntries,
        model: settings.ai_model_fast,
        allowFallback: true,
      });

      completeJob(db, job.id, {
        status: 'completed',
        summary: `Drafted via ${result.provider} using ${result.usedKbIds.length} KB facts.`,
        detail: { provider: result.provider, usedKbIds: result.usedKbIds, warning: result.warning },
      });

      return NextResponse.json(result);
    } catch (err) {
      completeJob(db, job.id, {
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : 'AI draft failed',
      });
      throw err;
    }
  } catch (error) {
    return apiErrorResponse(error);
  }
}
