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
    // Auto-seed on very first local boot if empty (disabled in production)
    if (process.env.NODE_ENV !== 'production') {
      const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
      if (userCount.c === 0) {
        seedDatabase();
      }
    }

    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      password?: unknown;
      deviceLabel?: unknown;
    } | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    if (typeof body.email !== 'string' || typeof body.password !== 'string') {
      return NextResponse.json({ error: 'Email and password are required' }, { status: 400 });
    }
    const email = body.email.trim();
    const password = body.password;
    if (!email || !password) {
      return NextResponse.json({ error: 'Email and password are required' }, { status: 400 });
    }
    if (email.length > 256 || password.length > 256) {
      return NextResponse.json({ error: 'Email or password is too long' }, { status: 400 });
    }
    const deviceLabel =
      typeof body.deviceLabel === 'string' && body.deviceLabel.trim()
        ? body.deviceLabel.trim().slice(0, 120)
        : undefined;

    const clientIp = extractClientIp(request);
    const limit = checkLoginRateLimit(clientIp, email);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many failed login attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} min.` },
        {
          status: 429,
          headers: { 'Retry-After': String(limit.retryAfterSec) },
        }
      );
    }

    const auth = authenticateEmailPassword(db, email, password, deviceLabel);
    if (!auth) {
      recordLoginFailure(clientIp, email);
      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
    }

    clearLoginFailures(clientIp, email);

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
