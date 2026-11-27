import { NextResponse } from 'next/server';
import { AuthError } from './services/auth';

export function apiErrorResponse(error: unknown) {
  if (error instanceof AuthError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  const message = error instanceof Error ? error.message : 'Unexpected server error';
  const status = /not found/i.test(message) ? 404 : /required|invalid|empty|cannot|blocked/i.test(message) ? 400 : 500;
  return NextResponse.json({ error: message }, { status });
}
