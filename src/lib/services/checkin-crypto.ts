import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';

export const CHECKIN_SESSION_COOKIE_SECURE = '__Host-checkin_session';
export const CHECKIN_SESSION_COOKIE_DEV = 'checkin_session';
export const CHECKIN_SESSION_TTL_SEC = 3600; // 1 hour

const MIN_TOKEN_SECRET_LEN = 32;
const PII_KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export class CheckinNotConfiguredError extends Error {
  readonly statusCode = 503;
  constructor(message = 'Check-in service is not configured.') {
    super(message);
    this.name = 'CheckinNotConfiguredError';
  }
}

export class CheckinCsrfError extends Error {
  readonly statusCode = 403;
  constructor(message = 'Forbidden: invalid origin or content type.') {
    super(message);
    this.name = 'CheckinCsrfError';
  }
}

/**
 * Decodes CHECKIN_PII_KEY (64-char hex or base64 encoding 32 raw bytes).
 * Fails closed with CheckinNotConfiguredError (HTTP 503) if missing or invalid length.
 */
export function getCheckinPiiKey(): Buffer {
  const raw = (process.env.CHECKIN_PII_KEY || '').trim();
  if (!raw) {
    throw new CheckinNotConfiguredError('CHECKIN_PII_KEY is missing.');
  }
  let buf: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    buf = Buffer.from(raw, 'hex');
  } else {
    buf = Buffer.from(raw, 'base64');
  }
  if (buf.length !== PII_KEY_BYTES) {
    throw new CheckinNotConfiguredError('CHECKIN_PII_KEY must decode to exactly 32 bytes (256 bits).');
  }
  return buf;
}

/**
 * Reads CHECKIN_TOKEN_SECRET (must be >= 32 characters).
 * Fails closed with CheckinNotConfiguredError (HTTP 503) if missing or short.
 */
export function getCheckinTokenSecret(): string {
  const raw = (process.env.CHECKIN_TOKEN_SECRET || '').trim();
  if (raw.length < MIN_TOKEN_SECRET_LEN) {
    throw new CheckinNotConfiguredError('CHECKIN_TOKEN_SECRET must be at least 32 characters.');
  }
  return raw;
}

export function isCheckinCryptoConfigured(): boolean {
  try {
    getCheckinPiiKey();
    getCheckinTokenSecret();
    return true;
  } catch {
    return false;
  }
}

export function getCheckinBaseUrl(): string {
  const raw = (process.env.CHECKIN_BASE_URL || 'https://checkin.hokkaidoseasons.com').trim();
  return raw.replace(/\/+$/, '');
}

/**
 * AES-256-GCM field-level encryption for guest PII in SQLite.
 * Format: v1:<iv_b64>:<tag_b64>:<ciphertext_b64>
 */
export function encryptPii(plaintext: string): string {
  const key = getCheckinPiiKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptPii(ciphertext: string): string {
  const key = getCheckinPiiKey();
  const parts = String(ciphertext || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted PII format.');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES) {
    throw new Error('Invalid encrypted PII envelope.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/**
 * Deterministic 192-bit HMAC check-in token (32 chars base64url).
 * Re-copyable indefinitely without storing raw or encrypted tokens in SQLite.
 * Bump tokenVersion to instantly revoke all previously sent links.
 */
export function deriveCheckinToken(reservationId: number, tokenVersion: number): string {
  const secret = getCheckinTokenSecret();
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`checkin-token:v1:${reservationId}:${tokenVersion}`)
    .digest();
  return mac.subarray(0, 24).toString('base64url');
}

/**
 * One-way SHA-256 hex digest stored in checkin_tokens.token_hash (UNIQUE indexed)
 * for O(1) constant-time lookup in /api/public/checkin/exchange.
 */
export function hashCheckinToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

/**
 * One-way keyed IP hash for audit logging without storing raw guest IP addresses.
 */
export function hashClientIp(ip: string): string {
  const secret = getCheckinTokenSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`checkin-ip:v1:${ip.trim()}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * Unambiguous 6-character short code formatted as XXX-XXX (excludes 0/O/1/I/L).
 */
const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function generateShortCode(): string {
  const bytes = crypto.randomBytes(6);
  let raw = '';
  for (let i = 0; i < 6; i++) {
    raw += SHORT_CODE_ALPHABET[bytes[i] % SHORT_CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 3)}-${raw.slice(3, 6)}`;
}

export function normalizeShortCode(input: string): string {
  const cleaned = String(input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== 6) return '';
  return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 6)}`;
}

/**
 * Signed guest check-in session cookie (__Host-checkin_session in prod, checkin_session in HTTP local dev).
 * Format: <payload_b64url>.<sig_b64url>
 */
export interface CheckinSessionPayload {
  rid: number; // reservation_id
  ver: number; // token_version
  exp: number; // unix epoch seconds
}

export function getCheckinSessionCookieName(): string {
  return process.env.STR_ALLOW_HTTP_COOKIE === '1'
    ? CHECKIN_SESSION_COOKIE_DEV
    : CHECKIN_SESSION_COOKIE_SECURE;
}

export function signCheckinSessionCookie(
  reservationId: number,
  tokenVersion: number,
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const secret = getCheckinTokenSecret();
  const payload: CheckinSessionPayload = {
    rid: reservationId,
    ver: tokenVersion,
    exp: nowSec + CHECKIN_SESSION_TTL_SEC,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`checkin-session:v1:${body}`)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifyCheckinSessionCookie(
  cookieValue: string | undefined | null,
  nowSec = Math.floor(Date.now() / 1000)
): CheckinSessionPayload | null {
  if (!cookieValue) return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  const secret = getCheckinTokenSecret();
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`checkin-session:v1:${body}`)
    .digest();
  const actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<CheckinSessionPayload>;
    if (
      typeof parsed.rid !== 'number' ||
      !Number.isInteger(parsed.rid) ||
      typeof parsed.ver !== 'number' ||
      !Number.isInteger(parsed.ver) ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < nowSec
    ) {
      return null;
    }
    return { rid: parsed.rid, ver: parsed.ver, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function buildCheckinSessionCookieOptions() {
  const allowHttp = process.env.STR_ALLOW_HTTP_COOKIE === '1';
  return {
    name: getCheckinSessionCookieName(),
    httpOnly: true,
    secure: !allowHttp,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: CHECKIN_SESSION_TTL_SEC,
  };
}

/**
 * Strict Origin + Content-Type: application/json CSRF guard for all public POST /api/public/checkin/* routes.
 */
export function assertPublicCheckinCsrf(request: NextRequest | Request): void {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) {
    throw new CheckinCsrfError('Content-Type must be application/json.');
  }

  const origin = (request.headers.get('origin') || '').trim();
  if (!origin) {
    throw new CheckinCsrfError('Missing Origin header.');
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new CheckinCsrfError('Malformed Origin header.');
  }

  const allowedOrigins = new Set<string>([new URL(getCheckinBaseUrl()).origin]);
  if (process.env.STR_ALLOW_HTTP_COOKIE === '1' || process.env.NODE_ENV !== 'production') {
    const host = (request.headers.get('host') || '').trim().toLowerCase();
    if (host.startsWith('localhost:') || host === 'localhost' || host.startsWith('127.0.0.1:') || host === '127.0.0.1') {
      allowedOrigins.add(`http://${host}`);
      allowedOrigins.add(`https://${host}`);
    }
  }

  if (!allowedOrigins.has(parsedOrigin.origin)) {
    throw new CheckinCsrfError(`Disallowed Origin: ${parsedOrigin.origin}`);
  }
}

/**
 * Validates first 16 bytes of an uploaded file against allowed magic bytes:
 * JPEG (FF D8 FF), PNG (89 50 4E 47), WebP (RIFF....WEBP), PDF (25 50 44 46).
 */
export type AllowedPassportMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export const ALLOWED_PASSPORT_MIMES: ReadonlySet<string> = new Set<AllowedPassportMime>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

export function detectMagicBytesMime(buf: Buffer | Uint8Array): AllowedPassportMime | null {
  if (buf.length < 4) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // PDF: %PDF (25 50 44 46)
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
    return 'application/pdf';
  }
  return null;
}

/**
 * Exact statutory retention calculation: checkout_date + 3 calendar years + 30 days.
 * Handles leap years (e.g., 2028) accurately without 1095-day drift.
 */
export function computeRetainUntilIso(checkoutIso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(checkoutIso || '').trim());
  if (!match) {
    throw new Error(`Invalid checkout date: ${checkoutIso}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Add 3 calendar years first, clamping Feb 29 -> Feb 28 in non-leap target year
  const targetYear = year + 3;
  const lastDayOfMonth = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfMonth);
  const dt = new Date(Date.UTC(targetYear, month - 1, clampedDay));
  // Add 30-day safety buffer
  dt.setUTCDate(dt.getUTCDate() + 30);
  return dt.toISOString().slice(0, 10);
}

/**
 * Token expiry: checkout_date + 1 day (23:59:59 JST -> ISO UTC).
 */
export function computeTokenExpiresAtIso(checkoutIso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(checkoutIso || '').trim());
  if (!match) {
    throw new Error(`Invalid checkout date: ${checkoutIso}`);
  }
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  dt.setUTCDate(dt.getUTCDate() + 1);
  // End of day JST (23:59:59+09:00 = 14:59:59Z)
  dt.setUTCHours(14, 59, 59, 0);
  return dt.toISOString();
}

export function todayJstDate(nowMs = Date.now()): string {
  return new Date(nowMs + 9 * 3_600_000).toISOString().slice(0, 10);
}
