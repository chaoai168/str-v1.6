import { NextRequest, NextResponse } from 'next/server';

const DEFAULT_CHECKIN_HOST = 'checkin.hokkaidoseasons.com';
const DEFAULT_OPS_HOST = 'ops.hokkaidoseasons.com';

/**
 * Normalizes ONLY the incoming Host header (ignores spoofed X-Forwarded-Host).
 * Lowercases and strips any :port suffix.
 */
export function normalizeRequestHost(rawHost: string | null): string {
  let host = String(rawHost || '').trim().toLowerCase();
  if (!host) return '';
  // Strip :port (preserving IPv6 brackets)
  const colonIdx = host.lastIndexOf(':');
  if (colonIdx > -1 && !host.endsWith(']')) {
    host = host.slice(0, colonIdx);
  }
  // Strip trailing DNS root dot(s) so "checkin.hokkaidoseasons.com." cannot bypass host checks
  return host.replace(/\.+$/, '');
}

export function isAllowedCheckinPath(pathname: string): boolean {
  if (pathname === '/' || pathname === '/c' || pathname.startsWith('/c/')) return true;
  if (pathname.startsWith('/api/public/checkin/')) return true;
  if (pathname.startsWith('/_next/static/')) return true;
  if (pathname === '/favicon.ico' || pathname === '/icon.svg') return true;
  return false;
}

export function isPublicCheckinOnlyPath(pathname: string): boolean {
  return pathname === '/c' || pathname.startsWith('/c/') || pathname.startsWith('/api/public/checkin/');
}

function applyCheckinSecurityHeaders(res: NextResponse, pathname: string): NextResponse {
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'no-referrer');
  res.headers.set('X-Frame-Options', 'DENY');
  res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (pathname === '/' || pathname === '/c' || pathname.startsWith('/c/') || pathname.startsWith('/api/public/checkin/')) {
    res.headers.set('Cache-Control', 'no-store');
  }
  return res;
}

export function middleware(req: NextRequest) {
  const host = normalizeRequestHost(req.headers.get('host'));
  const checkinHost = normalizeRequestHost(process.env.CHECKIN_HOST || DEFAULT_CHECKIN_HOST);
  const opsHost = normalizeRequestHost(process.env.OPS_HOST || DEFAULT_OPS_HOST);
  const pathname = req.nextUrl.pathname;

  // Block Next.js Server Action probes on check-in host or public check-in paths
  if (req.headers.has('next-action') && (host === checkinHost || isPublicCheckinOnlyPath(pathname))) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  // 1. Public Check-In Host: strictly allow only check-in paths, redirect / -> /c
  if (host === checkinHost) {
    if (!isAllowedCheckinPath(pathname)) {
      return new NextResponse('Not Found', { status: 404 });
    }
    if (pathname === '/') {
      const target = new URL(`https://${host}/c`);
      target.search = req.nextUrl.search;
      return applyCheckinSecurityHeaders(NextResponse.redirect(target, 307), pathname);
    }
    return applyCheckinSecurityHeaders(NextResponse.next(), pathname);
  }

  // 2. Ops Host: mutually isolate from public check-in routes
  if (host === opsHost) {
    if (isPublicCheckinOnlyPath(pathname)) {
      return new NextResponse('Not Found', { status: 404 });
    }
    return NextResponse.next();
  }

  // 3. Local dev/test (localhost / 127.0.0.1) only in non-production; fail closed (404) in production
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (process.env.NODE_ENV === 'production' || !isLocalHost) {
    return new NextResponse('Not Found', { status: 404 });
  }

  if (isPublicCheckinOnlyPath(pathname)) {
    return applyCheckinSecurityHeaders(NextResponse.next(), pathname);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/(.*)'],
};
