import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, requireRequestUser } from '@/lib/services/auth';
import { reviewKbProposal } from '@/lib/services/kb';
import type { KbCategory, KbScope } from '@/lib/types';

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    assertOwner(user);
    const { id } = await ctx.params;
    const proposalId = Number(id);
    const body = (await request.json()) as {
      decision?: 'approve' | 'dismiss';
      question?: string;
      answerEn?: string;
      answerJa?: string | null;
      scope?: KbScope;
      category?: KbCategory;
    };

    if (body.decision !== 'approve' && body.decision !== 'dismiss') {
      return NextResponse.json({ error: 'decision must be approve or dismiss' }, { status: 400 });
    }

    const result = reviewKbProposal(getDb(), proposalId, body.decision, user.email, {
      question: body.question,
      answerEn: body.answerEn,
      answerJa: body.answerJa,
      scope: body.scope,
      category: body.category,
    });

    if (!result) {
      return NextResponse.json({ error: 'Pending KB proposal not found' }, { status: 404 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
