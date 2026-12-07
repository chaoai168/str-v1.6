import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { generateGuestReplyDraft } from '@/lib/services/ai';
import { requireRequestUser } from '@/lib/services/auth';
import { completeJob, createJob, markJobRunning } from '@/lib/services/jobs';
import { getActiveFaqsForAi, getActiveKbForProperty } from '@/lib/services/kb';
import { getReservationDetail, saveReservationDraft } from '@/lib/services/reservations';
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
    const faqs = getActiveFaqsForAi(db, detail.reservation.property_id, targetLang);
    const propRow = db
      .prepare('SELECT variables_json, checkin_time, checkout_time FROM properties WHERE id = ?')
      .get(detail.reservation.property_id) as
      | { variables_json: string; checkin_time?: string; checkout_time?: string }
      | undefined;
    let brandPropertyName = detail.reservation.property_name_en;
    let propertyVariables: Record<string, string> = {};
    try {
      const parsedVars = JSON.parse(propRow?.variables_json || '{}') as Record<string, string>;
      propertyVariables = parsedVars;
      if (parsedVars.property_name?.trim()) brandPropertyName = parsedVars.property_name.trim();
    } catch {
      // fallback to name_en
    }

    const { job } = createJob(db, {
      lane: 'fast',
      action: 'ai_draft',
      targetLabel: `${detail.reservation.property_code} · ${detail.reservation.guest_first}`,
      reservationId: resId,
      propertyId: detail.reservation.property_id,
      createdBy: user.email,
    });
    markJobRunning(db, job.id);

    const trimmedInstruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
    if (trimmedInstruction) {
      saveReservationDraft(db, user, resId, {
        templateKey: 'AI_Instr',
        origin: 'manual',
        language: targetLang,
        body: trimmedInstruction,
      });
    }

    try {
      const result = await generateGuestReplyDraft({
        propertyCode: detail.reservation.property_code,
        propertyName: brandPropertyName,
        propertyNameJa: detail.reservation.property_name_ja,
        checkin: detail.reservation.checkin,
        checkout: detail.reservation.checkout,
        nights: detail.reservation.nights,
        adults: detail.reservation.adults,
        children: detail.reservation.children,
        actTtl: (detail.reservation as { act_ttl?: number | null }).act_ttl ?? null,
        status: detail.reservation.status,
        ota: detail.reservation.ota,
        checkinTime: propRow?.checkin_time || '15:00',
        checkoutTime: propRow?.checkout_time || '10:00',
        propertyVariables,
        guestFirst: detail.reservation.guest_first,
        guestLast: detail.reservation.guest_last,
        language: targetLang,
        instruction: trimmedInstruction || undefined,
        thread: detail.messages,
        kbEntries,
        faqs,
        model: settings.ai_model_fast,
        effort: settings.ai_effort,
        allowFallback: true,
      });

      saveReservationDraft(db, user, resId, {
        templateKey: 'AI_Draft',
        origin: 'ai',
        language: targetLang,
        body: result.draft,
        bodyJa: result.draftJa,
      });

      completeJob(db, job.id, {
        status: 'completed',
        summary: `Drafted via ${result.model} (${result.effort}, ${result.provider}) using ${result.usedKbIds.length} KB facts.`,
        detail: {
          provider: result.provider,
          model: result.model,
          effort: result.effort,
          usedKbIds: result.usedKbIds,
          hasInstruction: Boolean(trimmedInstruction),
          warning: result.warning,
        },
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
