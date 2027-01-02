import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, requireRequestUser } from '@/lib/services/auth';
import {
  getReservationDetail,
  retireEnquiry,
  setCleanStatus,
  setReplyNotRequired,
  updateManualNotes,
  updateReservationEditableFields,
  updateStageState,
} from '@/lib/services/reservations';
import type { CleanStatus, MessageLang, StageKey, StageState } from '@/lib/types';

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await ctx.params;
    const resId = Number(id);
    if (!Number.isInteger(resId) || resId <= 0) {
      return NextResponse.json({ error: 'Invalid reservation ID' }, { status: 400 });
    }
    const detail = getReservationDetail(getDb(), user, resId);
    if (!detail) {
      return NextResponse.json({ error: 'Reservation not found' }, { status: 404 });
    }
    return NextResponse.json(detail);
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const { id } = await ctx.params;
    const resId = Number(id);
    if (!Number.isInteger(resId) || resId <= 0) {
      return NextResponse.json({ error: 'Invalid reservation ID' }, { status: 400 });
    }
    const body = (await request.json()) as {
      cleanStatus?: CleanStatus;
      replyNotRequired?: boolean;
      retireEnquiry?: boolean;
      stageKey?: StageKey;
      stageState?: StageState;
      manualNotes?: string;
      guestFirst?: string;
      guestLast?: string;
      actTtl?: number;
      actNote?: string;
      guestLang?: MessageLang;
      phone?: string;
      email?: string;
      reminderAtJst?: string | null;
    };
    const db = getDb();
    let reRenderedDrafts = 0;

    if (
      body.guestFirst !== undefined ||
      body.guestLast !== undefined ||
      body.actTtl !== undefined ||
      body.actNote !== undefined ||
      body.guestLang !== undefined ||
      body.phone !== undefined ||
      body.email !== undefined ||
      body.reminderAtJst !== undefined
    ) {
      const r = updateReservationEditableFields(db, user, resId, {
        guestFirst: body.guestFirst,
        guestLast: body.guestLast,
        actTtl: body.actTtl,
        actNote: body.actNote,
        guestLang: body.guestLang,
        phone: body.phone,
        email: body.email,
        reminderAtJst: body.reminderAtJst,
      });
      reRenderedDrafts = r.reRenderedDrafts;
    }

    if (body.cleanStatus !== undefined) {
      setCleanStatus(db, user, resId, body.cleanStatus);
    }
    if (body.replyNotRequired !== undefined) {
      setReplyNotRequired(db, user, resId, Boolean(body.replyNotRequired));
    }
    if (body.retireEnquiry) {
      retireEnquiry(db, user, resId);
    }
    if (body.stageKey && body.stageState) {
      updateStageState(db, user, resId, body.stageKey, body.stageState);
    }
    if (body.manualNotes !== undefined) {
      updateManualNotes(db, user, resId, body.manualNotes);
    }

    const detail = getReservationDetail(db, user, resId);
    return NextResponse.json({ ...detail, reRenderedDrafts });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
