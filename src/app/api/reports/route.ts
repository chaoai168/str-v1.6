import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, requireRequestUser } from '@/lib/services/auth';
import {
  analyzePropertyGroupReviews,
  batchAnalyzeAllReviewGroups,
  deleteReviewAction,
  generateReviewReplyDraft,
  getFinancialReport,
  getReviewsWorkspace,
  getTaxReport,
  ingestDownloadedReviews,
  type IncomingReviewRecord,
  markReviewReplied,
  type ReportPeriodKey,
  uploadMonthlyTaxTabToMirror,
  upsertReviewAction,
} from '@/lib/services/reports';
import { syncReviewsFromBeds24 } from '@/lib/services/reviews-sync';

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const view = searchParams.get('view') || 'financial';

    if (view === 'tax') {
      const month = searchParams.get('month') || undefined;
      return NextResponse.json(getTaxReport(db, user, month));
    }

    if (view === 'reviews') {
      return NextResponse.json(getReviewsWorkspace(db, user));
    }

    const period = (searchParams.get('period') || 'this_month') as ReportPeriodKey;
    const startDate = searchParams.get('startDate') || undefined;
    const endDate = searchParams.get('endDate') || undefined;
    return NextResponse.json(getFinancialReport(db, user, { period, startDate, endDate }));
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    const db = getDb();
    const body = (await request.json()) as {
      action?:
        | 'draft_reply'
        | 'mark_replied'
        | 'save_action'
        | 'delete_action'
        | 'analyze_group'
        | 'batch_analyze'
        | 'ingest_reviews'
        | 'sync_reviews'
        | 'upload_tax_sheet';
      reviewId?: number;
      replyText?: string;
      actionId?: number;
      propertyId?: number;
      groupId?: string;
      month?: string;
      fromDate?: string;
      reviews?: IncomingReviewRecord[];
      category?: string;
      title?: string;
      detail?: string;
      assignee?: string;
      dueDate?: string | null;
      status?: 'open' | 'in_progress' | 'done';
      publishToKb?: boolean;
    };

    if (body.action === 'draft_reply' && body.reviewId) {
      const draft = generateReviewReplyDraft(db, user, Number(body.reviewId));
      return NextResponse.json({ draft });
    }

    if (body.action === 'mark_replied' && body.reviewId && body.replyText) {
      markReviewReplied(db, user, Number(body.reviewId), body.replyText);
      return NextResponse.json({ ok: true });
    }

    if (body.action === 'save_action' && body.propertyId && body.title) {
      const res = upsertReviewAction(db, user, {
        id: body.actionId,
        propertyId: Number(body.propertyId),
        category: body.category,
        title: body.title,
        detail: body.detail,
        assignee: body.assignee,
        dueDate: body.dueDate,
        status: body.status,
        publishToKb: body.publishToKb,
      });
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === 'delete_action' && body.actionId) {
      deleteReviewAction(db, user, Number(body.actionId));
      return NextResponse.json({ ok: true });
    }

    if (body.action === 'analyze_group' && body.groupId) {
      const result = await analyzePropertyGroupReviews(db, user, body.groupId);
      return NextResponse.json({ ok: true, result });
    }

    if (body.action === 'batch_analyze') {
      const results = await batchAnalyzeAllReviewGroups(db, user);
      return NextResponse.json({ ok: true, results });
    }

    if (body.action === 'ingest_reviews' && Array.isArray(body.reviews)) {
      const result = ingestDownloadedReviews(db, user, body.reviews);
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.action === 'sync_reviews') {
      const result = await syncReviewsFromBeds24(db, user, {
        fromDate: typeof body.fromDate === 'string' ? body.fromDate : undefined,
        triggerSource: 'manual',
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.action === 'upload_tax_sheet' && body.month) {
      assertOwner(user);
      const result = await uploadMonthlyTaxTabToMirror(db, user, body.month);
      return NextResponse.json({ ok: true, ...result });
    }

    return NextResponse.json({ error: 'Invalid reports POST action' }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
