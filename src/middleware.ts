import { NextRequest, NextResponse } from 'next/server';

const DEFAULT_CHECKIN_HOST = 'checkin.hokkaidoseasons.com';
const DEFAULT_OPS_HOST = 'ops.hokkaidoseasons.com';

/**
 * Normalizes ONLY the incoming Host header (ignores spoofed X-Forwarded-Host).
 * Lowercases and strips any :port suffix.
 */
export function normalizeRequestHost(rawHost: string | null): string {
  const host = String(rawHost || '').trim().toLowerCase();
  if (!host) return '';
  // Strip IPv6 brackets or :port
  const colonIdx = host.lastIndexOf(':');
  if (colonIdx > -1 && !host.endsWith(']')) {
    return host.slice(0, colonIdx);
  }
  return host;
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
  const checkinHost = (process.env.CHECKIN_HOST || DEFAULT_CHECKIN_HOST).trim().toLowerCase();
  const opsHost = (process.env.OPS_HOST || DEFAULT_OPS_HOST).trim().toLowerCase();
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
  if (host === opsHost && isPublicCheckinOnlyPath(pathname)) {
    return new NextResponse('Not Found', { status: 404 });
  }

  // 3. Local dev/test (localhost / 127.0.0.1): allow both while still applying security headers to /c
  if (isPublicCheckinOnlyPath(pathname)) {
    return applyCheckinSecurityHeaders(NextResponse.next(), pathname);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/(.*)'],
};
