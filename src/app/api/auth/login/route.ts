import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { seedDatabase } from '@/lib/db/seed';
import { authenticateEmailPassword, SESSION_COOKIE_NAME } from '@/lib/services/auth';
import {
  checkLoginRateLimit,
  clearLoginFailures,
  extractClientIp,
  recordLoginFailure,
} from '@/lib/services/login-rate-limit';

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

    const clientIp = extractClientIp(request);
    const limit = checkLoginRateLimit(clientIp, body.email);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many failed login attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} min.` },
        {
          status: 429,
          headers: { 'Retry-After': String(limit.retryAfterSec) },
        }
      );
    }

    const auth = authenticateEmailPassword(db, body.email, body.password, body.deviceLabel);
    if (!auth) {
      recordLoginFailure(clientIp, body.email);
      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
    }

    clearLoginFailures(clientIp, body.email);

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
