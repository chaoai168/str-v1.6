import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { seedDatabase } from '@/lib/db/seed';
import { authenticateEmailPassword, SESSION_COOKIE_NAME } from '@/lib/services/auth';

export async function POST(request: Request) {
  try {
    const db = getDb();
    // Auto-seed on very first local boot if empty so first login works immediately
    const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
    if (userCount.c === 0) {
      seedDatabase();
    }

    const body = (await request.json()) as { email?: string; password?: string; deviceLabel?: string };
    if (!body.email || !body.password) {
      return NextResponse.json({ error: 'Email and password are required' }, { status: 400 });
    }

    const auth = authenticateEmailPassword(db, body.email, body.password, body.deviceLabel);
    if (!auth) {
      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
    }

    const response = NextResponse.json({ user: auth.user });
    response.cookies.set(SESSION_COOKIE_NAME, auth.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production' && process.env.STR_ALLOW_HTTP_COOKIE !== '1',
      path: '/',
      expires: new Date(auth.expiresAt),
    });
    return response;
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Login failed' },
      { status: 500 }
    );
  }
}
