import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb } from '@/lib/db';
import { assertNotCleaner, assertOwner, requireRequestUser } from '@/lib/services/auth';
import { answerBootstrapQuestion, createBootstrapQuestionsFromText } from '@/lib/services/kb';
import type { KbCategory } from '@/lib/types';

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    assertNotCleaner(user);
    assertOwner(user);
    const db = getDb();

    const body = (await request.json()) as {
      mode?: 'analyze' | 'answer' | 'skip';
      propertyId?: number | null;
      sourceText?: string;
      questionId?: number;
      answer?: string;
      category?: KbCategory;
    };

    if (body.mode === 'analyze') {
      if (!body.sourceText?.trim()) {
        return NextResponse.json({ error: 'sourceText is required' }, { status: 400 });
      }
      const questions = await createBootstrapQuestionsFromText(
        db,
        { propertyId: body.propertyId ?? null, sourceText: body.sourceText },
        user.email
      );
      return NextResponse.json({ questions });
    }

    if (body.mode === 'answer' || body.mode === 'skip') {
      if (!body.questionId) {
        return NextResponse.json({ error: 'questionId is required' }, { status: 400 });
      }
      const result = answerBootstrapQuestion(
        db,
        body.questionId,
        { answer: body.answer, skip: body.mode === 'skip', category: body.category },
        user.email
      );
      if (!result) {
        return NextResponse.json({ error: 'Bootstrap question not found' }, { status: 404 });
      }
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: 'Invalid bootstrap mode' }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
