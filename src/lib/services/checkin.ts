import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import {
  ALLOWED_PASSPORT_MIMES,
  computeRetainUntilIso,
  computeTokenExpiresAtIso,
  decryptPii,
  deriveCheckinToken,
  detectMagicBytesMime,
  encryptPii,
  generateShortCode,
  getCheckinBaseUrl,
  getCheckinPiiKey,
  getCheckinTokenSecret,
  hashCheckinToken,
  isCheckinCryptoConfigured,
  normalizeShortCode,
  todayJstDate,
} from './checkin-crypto';
import {
  createR2Client,
  R2_MAX_UPLOAD_BYTES,
  R2_MIN_UPLOAD_BYTES,
  type CheckinR2Client,
} from './r2-client';
import {
  isCloudflareEmailConfigured,
  sendCloudflareReminderEmail,
  type CloudflareEmailPayload,
} from './reminders';

export const CHECKIN_MAX_UPLOADS_24H = 30;
export const CHECKIN_MAX_BYTES_24H = 60 * 1024 * 1024; // 60 MB
export const CHECKIN_ORPHAN_TTL_MS = 2 * 3_600_000; // 2 hours
export const CHECKIN_CANCELLED_PURGE_DAYS = 14;
export const CHECKIN_EMERGENCY_PHONE = (process.env.CHECKIN_EMERGENCY_PHONE || '+81-90-2814-8500').trim();

const ALLOWED_LOCALES = new Set(['en', 'ja', 'zh-TW', 'zh-CN', 'ko']);
const ALLOWED_RESIDENCY = new Set(['jp_resident', 'non_resident']);

export class CheckinHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'CheckinHttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface CheckinTokenInfo {
  reservationId: number;
  tokenVersion: number;
  rawToken: string;
  shortCode: string;
  checkinUrl: string;
  expiresAt: string;
}

export interface PublicCheckinSession {
  propertyName: string;
  propertyNameJa: string;
  region: string;
  checkinDate: string;
  checkoutDate: string;
  nights: number;
  expectedGuests: number;
  emergencyPhone: string;
  status: 'pending' | 'submitted' | 'verified' | 'reopened';
  submittedAt: string | null;
  canResubmit: boolean;
  guestSummary: Array<{
    guestIndex: number;
    initials: string;
    residency: 'jp_resident' | 'non_resident';
  }>;
}

export interface GuestCheckinInput {
  residency: 'jp_resident' | 'non_resident';
  nationality: string;
  fullName: string;
  address: string;
  contact: string;
  passportNo?: string | null;
  passportUploadId?: string | null;
}

export interface SubmitCheckinPayload {
  locale?: string;
  consentAccepted: boolean;
  consentVersion?: string;
  idempotencyKey?: string;
  guests: GuestCheckinInput[];
}

export interface SubmitCheckinResult {
  submissionId: number;
  version: number;
  status: 'submitted';
  alreadySubmitted: boolean;
  retainUntil: string;
}

export interface CheckinCleanupStats {
  cancelledStamped: number;
  cancelledPurged: number;
  datesUpdated: number;
  expiredPurged: number;
  orphansCleaned: number;
  r2Deleted: number;
}

// Simple in-memory rate limiter for short-code fallback lookups (10 tries / 15 min per IP or code)
interface RateBucket {
  count: number;
  resetAt: number;
}
const shortCodeRateLimits = new Map<string, RateBucket>();

export function resetCheckinRateLimitsForTest(): void {
  shortCodeRateLimits.clear();
}

function checkRateLimit(key: string, maxAttempts: number, windowMs: number, nowMs: number): boolean {
  if (shortCodeRateLimits.size > 2000) {
    for (const [k, b] of shortCodeRateLimits.entries()) {
      if (b.resetAt <= nowMs) {
        shortCodeRateLimits.delete(k);
      }
    }
  }
  const existing = shortCodeRateLimits.get(key);
  if (!existing || existing.resetAt <= nowMs) {
    shortCodeRateLimits.set(key, { count: 1, resetAt: nowMs + windowMs });
    return true;
  }
  if (existing.count >= maxAttempts) {
    return false;
  }
  existing.count += 1;
  return true;
}

function extractPermitNo(specsJson: string | null | undefined): string {
  if (!specsJson) return '';
  try {
    const parsed = JSON.parse(specsJson) as { permitNo?: string };
    const v = String(parsed.permitNo || '').trim();
    return v && v !== 'NA' ? v : '';
  } catch {
    return '';
  }
}

export function isJapaneseNationality(nationality: string): boolean {
  const norm = nationality.trim().toLowerCase();
  return (
    norm === 'japan' ||
    norm === 'japanese' ||
    norm === 'jp' ||
    norm === 'jpn' ||
    norm === '日本' ||
    norm === '日本国'
  );
}

export function requiresPassport(residency: 'jp_resident' | 'non_resident', _nationality?: string): boolean {
  return residency === 'non_resident';
}

function isGibberishRepeated(value: string): boolean {
  const compact = value.replace(/\s+/g, '');
  if (compact.length >= 3 && /^(.)\1+$/.test(compact)) return true;
  return false;
}

function isDigitsOrPunctOnly(value: string): boolean {
  return /^[\d\s\-_.,/+()]+$/.test(value);
}

function normalizeContactInput(raw: string): string {
  return String(raw || '')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000]/g, ' ')
    .replace(/[ー―‐−]/g, '-')
    .trim();
}

function isValidContact(contact: string): boolean {
  const trimmed = normalizeContactInput(contact);
  if (!trimmed || trimmed.length > 120) return false;
  if (trimmed.includes('@')) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
  }
  const digits = trimmed.replace(/[\s\-().+]/g, '');
  return /^\d{7,15}$/.test(digits);
}

function maskGuestInitials(fullName: string): string {
  const clean = fullName.trim();
  if (!clean) return '***';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return parts.map((p) => `${Array.from(p)[0]}.`).join('');
  }
  const chars = Array.from(clean);
  if (chars.length <= 1) return `${chars[0]}*`;
  return `${chars[0]}${'*'.repeat(Math.min(3, chars.length - 1))}`;
}

function mimeToExt(mime: string): string {
  switch (mime) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'application/pdf':
      return 'pdf';
    default:
      return 'bin';
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Ensures an active deterministic check-in token exists for a confirmed reservation.
 * Idempotent: returns the exact same URL/token on repeated calls unless rotated/revoked.
 */
export function ensureCheckinTokenForReservation(
  db: DatabaseSync,
  reservationId: number
): CheckinTokenInfo | null {
  // Fail closed if CHECKIN_TOKEN_SECRET / CHECKIN_PII_KEY missing or invalid
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const res = db
    .prepare(`SELECT id, status, checkout FROM reservations WHERE id = ?`)
    .get(reservationId) as { id: number; status: string; checkout: string } | undefined;

  if (!res || res.status !== 'confirmed') {
    return null;
  }

  const expiresAt = computeTokenExpiresAtIso(res.checkout);
  const existing = db
    .prepare(
      `SELECT id, token_version, token_hash, short_code, expires_at, revoked_at
       FROM checkin_tokens
       WHERE reservation_id = ?`
    )
    .get(reservationId) as
    | {
        id: number;
        token_version: number;
        token_hash: string;
        short_code: string;
        expires_at: string;
        revoked_at: string | null;
      }
    | undefined;

  if (existing && !existing.revoked_at) {
    const rawToken = deriveCheckinToken(reservationId, existing.token_version);
    const tokenHash = hashCheckinToken(rawToken);
    if (existing.expires_at !== expiresAt || existing.token_hash !== tokenHash) {
      db.prepare(`UPDATE checkin_tokens SET expires_at = ?, token_hash = ? WHERE id = ?`).run(
        expiresAt,
        tokenHash,
        existing.id
      );
    }
    return {
      reservationId,
      tokenVersion: existing.token_version,
      rawToken,
      shortCode: existing.short_code,
      checkinUrl: `${getCheckinBaseUrl()}/c/${rawToken}`,
      expiresAt,
    };
  }

  // Generate fresh row (or rotate if previously revoked)
  const nextVersion = existing ? existing.token_version + 1 : 1;
  const rawToken = deriveCheckinToken(reservationId, nextVersion);
  const tokenHash = hashCheckinToken(rawToken);

  for (let attempt = 0; attempt < 10; attempt++) {
    const shortCode = existing?.short_code || generateShortCode();
    try {
      if (existing) {
        db.prepare(
          `UPDATE checkin_tokens
           SET token_version = ?, token_hash = ?, short_code = ?, expires_at = ?, revoked_at = NULL
           WHERE id = ?`
        ).run(nextVersion, tokenHash, shortCode, expiresAt, existing.id);
      } else {
        db.prepare(
          `INSERT INTO checkin_tokens (reservation_id, token_version, token_hash, short_code, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        ).run(reservationId, nextVersion, tokenHash, shortCode, expiresAt);
      }
      return {
        reservationId,
        tokenVersion: nextVersion,
        rawToken,
        shortCode,
        checkinUrl: `${getCheckinBaseUrl()}/c/${rawToken}`,
        expiresAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('UNIQUE') || attempt === 9) throw err;
    }
  }
  return null;
}

/**
 * Revokes previous check-in link for a reservation by bumping token_version and generating a new short_code.
 */
export function rotateCheckinTokenForReservation(
  db: DatabaseSync,
  reservationId: number,
  actorEmail = 'system'
): CheckinTokenInfo | null {
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const res = db
    .prepare(`SELECT id, status, checkout FROM reservations WHERE id = ?`)
    .get(reservationId) as { id: number; status: string; checkout: string } | undefined;
  if (!res || res.status !== 'confirmed') return null;

  const existing = db
    .prepare(`SELECT id, token_version FROM checkin_tokens WHERE reservation_id = ?`)
    .get(reservationId) as { id: number; token_version: number } | undefined;

  const nextVersion = existing ? existing.token_version + 1 : 1;
  const rawToken = deriveCheckinToken(reservationId, nextVersion);
  const tokenHash = hashCheckinToken(rawToken);
  const expiresAt = computeTokenExpiresAtIso(res.checkout);

  for (let attempt = 0; attempt < 10; attempt++) {
    const shortCode = generateShortCode();
    try {
      if (existing) {
        db.prepare(
          `UPDATE checkin_tokens
           SET token_version = ?, token_hash = ?, short_code = ?, expires_at = ?, revoked_at = NULL
           WHERE id = ?`
        ).run(nextVersion, tokenHash, shortCode, expiresAt, existing.id);
      } else {
        db.prepare(
          `INSERT INTO checkin_tokens (reservation_id, token_version, token_hash, short_code, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        ).run(reservationId, nextVersion, tokenHash, shortCode, expiresAt);
      }
      recordAudit(db, actorEmail, 'checkin_token_rotated', 'reservation', reservationId, null, {
        tokenVersion: nextVersion,
      });
      return {
        reservationId,
        tokenVersion: nextVersion,
        rawToken,
        shortCode,
        checkinUrl: `${getCheckinBaseUrl()}/c/${rawToken}`,
        expiresAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('UNIQUE') || attempt === 9) throw err;
    }
  }
  return null;
}

/**
 * O(1) exchange of a raw magic-link token via UNIQUE indexed checkin_tokens.token_hash.
 */
export function exchangeCheckinToken(
  db: DatabaseSync,
  rawToken: string,
  nowMs = Date.now()
): { reservationId: number; tokenVersion: number } {
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const trimmed = String(rawToken || '').trim();
  if (trimmed.length < 16 || trimmed.length > 128) {
    throw new CheckinHttpError(404, 'INVALID_TOKEN', 'Check-in link is invalid or expired.');
  }

  const tokenHash = hashCheckinToken(trimmed);
  const row = db
    .prepare(
      `SELECT t.reservation_id, t.token_version, t.expires_at, t.revoked_at, r.status
       FROM checkin_tokens t
       JOIN reservations r ON r.id = t.reservation_id
       WHERE t.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        reservation_id: number;
        token_version: number;
        expires_at: string;
        revoked_at: string | null;
        status: string;
      }
    | undefined;

  if (!row || row.revoked_at || row.status !== 'confirmed') {
    throw new CheckinHttpError(404, 'INVALID_TOKEN', 'Check-in link is invalid or expired.');
  }

  if (Date.parse(row.expires_at) < nowMs) {
    throw new CheckinHttpError(410, 'TOKEN_EXPIRED', 'This check-in link has expired.');
  }

  // Constant-time HMAC verification against derived token
  const expected = Buffer.from(deriveCheckinToken(row.reservation_id, row.token_version), 'utf8');
  const actual = Buffer.from(trimmed, 'utf8');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new CheckinHttpError(404, 'INVALID_TOKEN', 'Check-in link is invalid or expired.');
  }

  return { reservationId: row.reservation_id, tokenVersion: row.token_version };
}

/**
 * Fallback exchange via 6-char short_code (XXX-XXX) + exact check-in date (YYYY-MM-DD).
 */
export function exchangeShortCode(
  db: DatabaseSync,
  shortCodeInput: string,
  checkinDateInput: string,
  clientIpKey: string,
  nowMs = Date.now()
): { reservationId: number; tokenVersion: number } {
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const windowMs = 15 * 60_000;
  if (!checkRateLimit(`ip:${clientIpKey}`, 10, windowMs, nowMs)) {
    throw new CheckinHttpError(429, 'RATE_LIMITED', 'Too many attempts. Please try again in 15 minutes.');
  }

  const normalizedCode = normalizeShortCode(shortCodeInput);
  const checkinDate = String(checkinDateInput || '').trim();
  if (!normalizedCode || !/^\d{4}-\d{2}-\d{2}$/.test(checkinDate)) {
    throw new CheckinHttpError(404, 'INVALID_CODE', 'Booking code or check-in date did not match.');
  }

  if (!checkRateLimit(`code:${normalizedCode}`, 10, windowMs, nowMs)) {
    throw new CheckinHttpError(429, 'RATE_LIMITED', 'Too many attempts for this code. Please try again later.');
  }

  const row = db
    .prepare(
      `SELECT t.reservation_id, t.token_version, t.expires_at, t.revoked_at, r.status, r.checkin
       FROM checkin_tokens t
       JOIN reservations r ON r.id = t.reservation_id
       WHERE t.short_code = ? AND r.checkin = ?`
    )
    .get(normalizedCode, checkinDate) as
    | {
        reservation_id: number;
        token_version: number;
        expires_at: string;
        revoked_at: string | null;
        status: string;
        checkin: string;
      }
    | undefined;

  if (!row || row.revoked_at || row.status !== 'confirmed') {
    throw new CheckinHttpError(404, 'INVALID_CODE', 'Booking code or check-in date did not match.');
  }

  if (Date.parse(row.expires_at) < nowMs) {
    throw new CheckinHttpError(410, 'TOKEN_EXPIRED', 'This check-in link has expired.');
  }

  return { reservationId: row.reservation_id, tokenVersion: row.token_version };
}

/**
 * General entry lookup via OTA Reservation Number + exact Check-In Date (YYYY-MM-DD).
 * Rate-limited per IP and per normalized reservation number. Rejects multi-unit collisions
 * cleanly with 409 MULTI_UNIT_USE_LINK so rooms never mix.
 */
export function exchangeReservationLookup(
  db: DatabaseSync,
  reservationNoInput: string,
  checkinDateInput: string,
  clientIpKey: string,
  nowMs = Date.now()
): { reservationId: number; tokenVersion: number } {
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const windowMs = 15 * 60_000;
  if (!checkRateLimit(`ip:${clientIpKey}`, 10, windowMs, nowMs)) {
    throw new CheckinHttpError(429, 'RATE_LIMITED', 'Too many attempts. Please try again in 15 minutes.');
  }

  const normalizedResNo = String(reservationNoInput || '').trim();
  const checkinDate = String(checkinDateInput || '').trim();
  if (normalizedResNo.length < 3 || normalizedResNo.length > 64 || !/^\d{4}-\d{2}-\d{2}$/.test(checkinDate)) {
    throw new CheckinHttpError(404, 'INVALID_RESERVATION', 'Reservation number or check-in date did not match.');
  }

  if (!checkRateLimit(`res:${normalizedResNo.toLowerCase()}`, 10, windowMs, nowMs)) {
    throw new CheckinHttpError(429, 'RATE_LIMITED', 'Too many attempts for this reservation. Please try again later.');
  }

  const matches = db
    .prepare(
      `SELECT id, checkout
       FROM reservations
       WHERE LOWER(TRIM(reservation_no)) = LOWER(?)
         AND checkin = ?
         AND status = 'confirmed'`
    )
    .all(normalizedResNo, checkinDate) as Array<{ id: number; checkout: string }>;

  if (matches.length === 0) {
    throw new CheckinHttpError(404, 'INVALID_RESERVATION', 'Reservation number or check-in date did not match.');
  }
  if (matches.length > 1) {
    throw new CheckinHttpError(
      409,
      'MULTI_UNIT_USE_LINK',
      'Multiple rooms share this reservation number. Please open the personal check-in link from your booking message.'
    );
  }

  const resId = matches[0].id;

  // Never un-revoke an explicitly revoked check-in token via general lookup
  const existingTok = db
    .prepare(`SELECT revoked_at FROM checkin_tokens WHERE reservation_id = ?`)
    .get(resId) as { revoked_at: string | null } | undefined;
  if (existingTok?.revoked_at) {
    throw new CheckinHttpError(404, 'INVALID_RESERVATION', 'Check-in link is no longer active. Please contact the host.');
  }

  // Auto-lock on first submit: once submitted, fallback lookup cannot be used to edit or overwrite data
  const latestSub = db
    .prepare(
      `SELECT status FROM checkin_submissions
       WHERE reservation_id = ? AND is_latest = 1 AND purged_at IS NULL`
    )
    .get(resId) as { status: string } | undefined;
  if (latestSub) {
    throw new CheckinHttpError(
      409,
      'ALREADY_SUBMITTED',
      'Check-in has already been submitted for this booking. Please message us via your booking platform if changes are needed.'
    );
  }

  const tokenInfo = ensureCheckinTokenForReservation(db, resId);
  if (!tokenInfo) {
    throw new CheckinHttpError(404, 'INVALID_RESERVATION', 'Reservation is not eligible for check-in.');
  }
  if (Date.parse(tokenInfo.expiresAt) < nowMs) {
    throw new CheckinHttpError(410, 'TOKEN_EXPIRED', 'This check-in link has expired.');
  }

  return { reservationId: tokenInfo.reservationId, tokenVersion: tokenInfo.tokenVersion };
}

/**
 * Returns zero-PII session summary for an authenticated guest check-in cookie.
 */
export function getPublicCheckinSession(
  db: DatabaseSync,
  reservationId: number,
  tokenVersion: number,
  nowMs = Date.now()
): PublicCheckinSession {
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const row = db
    .prepare(
      `SELECT t.token_version, t.expires_at, t.revoked_at,
              r.status, r.checkin, r.checkout, r.nights, r.adults, r.children, r.infants, r.act_ttl,
              p.name_en, p.name_ja, p.region
       FROM checkin_tokens t
       JOIN reservations r ON r.id = t.reservation_id
       JOIN properties p ON p.id = r.property_id
       WHERE t.reservation_id = ?`
    )
    .get(reservationId) as
    | {
        token_version: number;
        expires_at: string;
        revoked_at: string | null;
        status: string;
        checkin: string;
        checkout: string;
        nights: number;
        adults: number;
        children: number;
        infants: number;
        act_ttl: number | null;
        name_en: string;
        name_ja: string;
        region: string;
      }
    | undefined;

  if (!row || row.revoked_at || row.token_version !== tokenVersion || row.status !== 'confirmed') {
    throw new CheckinHttpError(401, 'SESSION_INVALID', 'Check-in session is no longer valid.');
  }
  if (Date.parse(row.expires_at) < nowMs) {
    throw new CheckinHttpError(410, 'TOKEN_EXPIRED', 'This check-in link has expired.');
  }

  const latest = db
    .prepare(
      `SELECT id, status, submitted_at
       FROM checkin_submissions
       WHERE reservation_id = ? AND is_latest = 1 AND purged_at IS NULL`
    )
    .get(reservationId) as { id: number; status: 'submitted' | 'verified' | 'reopened'; submitted_at: string } | undefined;

  const guestSummary: PublicCheckinSession['guestSummary'] = [];
  if (latest) {
    const guests = db
      .prepare(
        `SELECT guest_index, residency, full_name_enc
         FROM checkin_guests
         WHERE submission_id = ?
         ORDER BY guest_index ASC`
      )
      .all(latest.id) as Array<{ guest_index: number; residency: 'jp_resident' | 'non_resident'; full_name_enc: string }>;

    for (const g of guests) {
      let initials = '***';
      try {
        initials = maskGuestInitials(decryptPii(g.full_name_enc));
      } catch {
        initials = '***';
      }
      guestSummary.push({
        guestIndex: g.guest_index,
        initials,
        residency: g.residency,
      });
    }
  }

  const expectedFromBreakdown = (row.adults || 0) + (row.children || 0) + (row.infants || 0);
  const expectedGuests = Math.max(1, row.act_ttl ?? expectedFromBreakdown);
  const status = latest?.status ?? 'pending';

  return {
    propertyName: row.name_en,
    propertyNameJa: row.name_ja,
    region: row.region,
    checkinDate: row.checkin,
    checkoutDate: row.checkout,
    nights: row.nights,
    expectedGuests,
    emergencyPhone: CHECKIN_EMERGENCY_PHONE,
    status,
    submittedAt: latest?.submitted_at ?? null,
    canResubmit: status === 'pending',
    guestSummary,
  };
}

/**
 * Issues a 5-minute presigned R2 PUT URL for a passport photo/PDF with exact signed content-length.
 * Enforces 15 files / 40 MB per 24h cap per reservation.
 */
export function createPresignedPassportUpload(
  db: DatabaseSync,
  reservationId: number,
  tokenVersion: number,
  input: { contentType: string; sizeBytes: number },
  deps: { r2Client?: CheckinR2Client; nowMs?: number } = {}
): { uploadId: string; putUrl: string; headers: Record<string, string>; expiresAt: string } {
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const nowMs = deps.nowMs ?? Date.now();
  // Verify session is still active & reservation confirmed
  const session = getPublicCheckinSession(db, reservationId, tokenVersion, nowMs);
  if (!session.canResubmit) {
    throw new CheckinHttpError(
      409,
      'ALREADY_SUBMITTED',
      'Your check-in has already been submitted. Uploads are closed.'
    );
  }

  const contentType = String(input.contentType || '').trim().toLowerCase();
  if (!ALLOWED_PASSPORT_MIMES.has(contentType)) {
    throw new CheckinHttpError(400, 'INVALID_MIME', 'Unsupported file type. Allowed: JPEG, PNG, WebP, or PDF.');
  }

  const sizeBytes = Number(input.sizeBytes);
  if (!Number.isInteger(sizeBytes) || sizeBytes < R2_MIN_UPLOAD_BYTES || sizeBytes > R2_MAX_UPLOAD_BYTES) {
    throw new CheckinHttpError(
      400,
      'INVALID_SIZE',
      `File size must be between 1 KB and ${Math.round(R2_MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`
    );
  }

  // Enforce 24h per-reservation upload quota
  const cutoff24h = new Date(nowMs - 24 * 3_600_000).toISOString().replace('T', ' ').slice(0, 19);
  const quota = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes
       FROM checkin_temp_uploads
       WHERE reservation_id = ? AND created_at >= ?`
    )
    .get(reservationId, cutoff24h) as { cnt: number; total_bytes: number };

  if (quota.cnt >= CHECKIN_MAX_UPLOADS_24H || quota.total_bytes + sizeBytes > CHECKIN_MAX_BYTES_24H) {
    throw new CheckinHttpError(
      429,
      'UPLOAD_QUOTA_EXCEEDED',
      'Upload limit reached for this booking. Please contact the host if you need assistance.'
    );
  }

  const r2 = deps.r2Client ?? createR2Client();
  const uploadId = crypto.randomUUID();
  const monthPrefix = todayJstDate(nowMs).slice(0, 7);
  const ext = mimeToExt(contentType);
  const r2Key = `passports/${monthPrefix}/${reservationId}/${uploadId}.${ext}`;

  const presigned = r2.presignPut({
    key: r2Key,
    contentType,
    contentLength: sizeBytes,
    now: new Date(nowMs),
  });

  db.prepare(
    `INSERT INTO checkin_temp_uploads (id, reservation_id, r2_key, mime_type, size_bytes)
     VALUES (?, ?, ?, ?, ?)`
  ).run(uploadId, reservationId, r2Key, contentType, sizeBytes);

  return {
    uploadId,
    putUrl: presigned.url,
    headers: presigned.headers,
    expiresAt: presigned.expiresAt,
  };
}

function validateAndNormalizeGuests(guests: GuestCheckinInput[]): Array<{
  residency: 'jp_resident' | 'non_resident';
  nationality: string;
  fullName: string;
  address: string;
  contact: string;
  passportNo: string | null;
  passportUploadId: string | null;
}> {
  if (!Array.isArray(guests) || guests.length < 1 || guests.length > 20) {
    throw new CheckinHttpError(400, 'INVALID_GUEST_COUNT', 'Between 1 and 20 guests are required.');
  }

  const out: Array<{
    residency: 'jp_resident' | 'non_resident';
    nationality: string;
    fullName: string;
    address: string;
    contact: string;
    passportNo: string | null;
    passportUploadId: string | null;
  }> = [];

  const seenUploadIds = new Set<string>();

  for (let i = 0; i < guests.length; i++) {
    const g = guests[i];
    const label = `Guest ${i + 1}`;
    if (!g || !ALLOWED_RESIDENCY.has(g.residency)) {
      throw new CheckinHttpError(400, 'INVALID_RESIDENCY', `${label}: residency must be jp_resident or non_resident.`);
    }

    const nationality = String(g.nationality || '').trim();
    if (nationality && (nationality.length > 80 || isDigitsOrPunctOnly(nationality) || isGibberishRepeated(nationality))) {
      throw new CheckinHttpError(400, 'INVALID_NATIONALITY', `${label}: valid nationality is required.`);
    }

    const fullName = String(g.fullName || '').trim();
    if (fullName.length < 1 || fullName.length > 120 || isDigitsOrPunctOnly(fullName) || isGibberishRepeated(fullName)) {
      throw new CheckinHttpError(400, 'INVALID_NAME', `${label}: valid full name is required.`);
    }

    const address = String(g.address || '').trim();
    if (address.length < 5 || address.length > 300 || isDigitsOrPunctOnly(address) || isGibberishRepeated(address)) {
      throw new CheckinHttpError(400, 'INVALID_ADDRESS', `${label}: valid residential address is required.`);
    }

    const contact = normalizeContactInput(String(g.contact || ''));
    if (!isValidContact(contact)) {
      throw new CheckinHttpError(400, 'INVALID_CONTACT', `${label}: valid phone number or email address is required.`);
    }

    const needsPassport = requiresPassport(g.residency, nationality);
    let passportNo: string | null = null;
    let passportUploadId: string | null = null;

    if (needsPassport) {
      const rawPassport = String(g.passportNo || '')
        .toUpperCase()
        .replace(/[\s\-]/g, '');
      if (rawPassport && !/^[A-Z0-9]{5,20}$/.test(rawPassport)) {
        throw new CheckinHttpError(400, 'INVALID_PASSPORT_NO', `${label}: valid passport number (5–20 letters/digits) is required.`);
      }
      const uploadId = String(g.passportUploadId || '').trim();
      if (!uploadId) {
        throw new CheckinHttpError(400, 'MISSING_PASSPORT_UPLOAD', `${label}: passport photo or PDF upload is required.`);
      }
      if (seenUploadIds.has(uploadId)) {
        throw new CheckinHttpError(400, 'DUPLICATE_UPLOAD_ID', `${label}: each guest must upload their own passport file.`);
      }
      seenUploadIds.add(uploadId);
      passportNo = rawPassport || null;
      passportUploadId = uploadId;
    }

    out.push({
      residency: g.residency,
      nationality,
      fullName,
      address,
      contact,
      passportNo,
      passportUploadId,
    });
  }

  return out;
}

/**
 * Validates, verifies uploaded passport magic bytes in R2, encrypts PII, persists submission atomically,
 * deletes superseded resubmit R2 objects immediately, and sends a zero-PII email alert to the host.
 */
export async function submitGuestCheckin(
  db: DatabaseSync,
  reservationId: number,
  tokenVersion: number,
  payload: SubmitCheckinPayload,
  deps: {
    ipHash?: string | null;
    r2Client?: CheckinR2Client;
    sendEmail?: (payload: CloudflareEmailPayload) => Promise<{ messageId: string }>;
    nowMs?: number;
  } = {}
): Promise<SubmitCheckinResult> {
  getCheckinTokenSecret();
  getCheckinPiiKey();

  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Verify token/session + reservation confirmed
  const session = getPublicCheckinSession(db, reservationId, tokenVersion, nowMs);

  const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim().slice(0, 128) : null;
  if (idempotencyKey) {
    const dup = db
      .prepare(
        `SELECT id, version, retain_until
         FROM checkin_submissions
         WHERE idempotency_key = ? AND reservation_id = ?`
      )
      .get(idempotencyKey, reservationId) as { id: number; version: number; retain_until: string } | undefined;
    if (dup) {
      return {
        submissionId: dup.id,
        version: dup.version,
        status: 'submitted',
        alreadySubmitted: true,
        retainUntil: dup.retain_until,
      };
    }
  }

  if (!session.canResubmit) {
    throw new CheckinHttpError(
      409,
      'ALREADY_SUBMITTED',
      'Your check-in has already been submitted. Please message us via your booking platform if you need to update details.'
    );
  }

  if (!payload.consentAccepted) {
    throw new CheckinHttpError(400, 'CONSENT_REQUIRED', 'You must accept the privacy and statutory register notice.');
  }

  const locale = payload.locale && ALLOWED_LOCALES.has(payload.locale) ? payload.locale : 'en';
  const consentVersion = String(payload.consentVersion || 'v1').trim().slice(0, 32) || 'v1';
  const normalizedGuests = validateAndNormalizeGuests(payload.guests);

  // Resolve and authorize every uploaded passport file before touching R2
  const tempByUploadId = new Map<
    string,
    { id: string; reservation_id: number; r2_key: string; mime_type: string; size_bytes: number; committed_at: string | null }
  >();

  for (const g of normalizedGuests) {
    if (!g.passportUploadId) continue;
    const temp = db
      .prepare(
        `SELECT id, reservation_id, r2_key, mime_type, size_bytes, committed_at
         FROM checkin_temp_uploads
         WHERE id = ?`
      )
      .get(g.passportUploadId) as
      | {
          id: string;
          reservation_id: number;
          r2_key: string;
          mime_type: string;
          size_bytes: number;
          committed_at: string | null;
        }
      | undefined;

    if (!temp) {
      throw new CheckinHttpError(400, 'UPLOAD_NOT_FOUND', 'Uploaded passport file was not found or expired. Please re-upload.');
    }
    if (temp.reservation_id !== reservationId) {
      throw new CheckinHttpError(403, 'UPLOAD_FORBIDDEN', 'Uploaded file does not belong to this reservation.');
    }
    if (temp.committed_at) {
      throw new CheckinHttpError(400, 'UPLOAD_ALREADY_USED', 'Uploaded file was already submitted. Please upload a fresh copy.');
    }
    tempByUploadId.set(g.passportUploadId, temp);
  }

  // Verify every uploaded passport object exists in R2, within size bounds, and passes magic-byte check
  const verifiedFiles = new Map<string, { r2Key: string; mime: string; sizeBytes: number }>();
  const r2 = tempByUploadId.size > 0 || session.status !== 'pending' ? (deps.r2Client ?? createR2Client()) : deps.r2Client;

  for (const [uploadId, temp] of tempByUploadId.entries()) {
    if (!r2) {
      throw new CheckinHttpError(503, 'R2_UNAVAILABLE', 'Storage service unavailable.');
    }
    const head = await r2.headObject(temp.r2_key);
    if (
      !head.exists ||
      head.contentLength === null ||
      head.contentLength < R2_MIN_UPLOAD_BYTES ||
      head.contentLength > R2_MAX_UPLOAD_BYTES
    ) {
      if (head.exists) {
        await r2.deleteObject(temp.r2_key).catch(() => {});
      }
      db.prepare(`DELETE FROM checkin_temp_uploads WHERE id = ?`).run(temp.id);
      throw new CheckinHttpError(400, 'INVALID_UPLOAD_OBJECT', 'Uploaded passport file is missing or invalid size. Please re-upload.');
    }

    const headerBytes = await r2.getObjectRange(temp.r2_key, 0, 15);
    const detectedMime = detectMagicBytesMime(headerBytes);
    if (!detectedMime) {
      await r2.deleteObject(temp.r2_key).catch(() => {});
      db.prepare(`DELETE FROM checkin_temp_uploads WHERE id = ?`).run(temp.id);
      throw new CheckinHttpError(
        400,
        'INVALID_FILE_SIGNATURE',
        'Uploaded file is not a valid JPEG, PNG, WebP, or PDF. Please upload a clear passport photo or PDF.'
      );
    }

    verifiedFiles.set(uploadId, {
      r2Key: temp.r2_key,
      mime: detectedMime,
      sizeBytes: head.contentLength,
    });
  }

  // Load reservation + property snapshot for statutory immutability
  const resRow = db
    .prepare(
      `SELECT r.id, r.property_id, r.reservation_no, r.checkin, r.checkout,
              p.code AS property_code, p.name_en AS property_name, p.specs_json
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.id = ?`
    )
    .get(reservationId) as
    | {
        id: number;
        property_id: number;
        reservation_no: string;
        checkin: string;
        checkout: string;
        property_code: string;
        property_name: string;
        specs_json: string | null;
      }
    | undefined;

  if (!resRow) {
    throw new CheckinHttpError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found.');
  }

  const permitNo = extractPermitNo(resRow.specs_json);
  const retainUntil = computeRetainUntilIso(resRow.checkout);
  const supersededR2Keys: string[] = [];
  let submissionId = 0;
  let version = 1;

  db.exec('BEGIN IMMEDIATE');
  try {
    // Re-check verified status inside write lock
    const prevLatest = db
      .prepare(
        `SELECT id, version, status
         FROM checkin_submissions
         WHERE reservation_id = ? AND is_latest = 1`
      )
      .get(reservationId) as { id: number; version: number; status: string } | undefined;

    if (prevLatest && prevLatest.status === 'verified') {
      throw new CheckinHttpError(409, 'ALREADY_VERIFIED', 'Your check-in has already been verified.');
    }

    if (prevLatest) {
      version = prevLatest.version + 1;
      // Collect R2 keys from superseded version(s) so they are deleted immediately after commit
      const oldKeys = db
        .prepare(
          `SELECT g.passport_r2_key
           FROM checkin_guests g
           JOIN checkin_submissions s ON s.id = g.submission_id
           WHERE s.reservation_id = ? AND g.passport_r2_key IS NOT NULL`
        )
        .all(reservationId) as Array<{ passport_r2_key: string }>;
      for (const row of oldKeys) {
        supersededR2Keys.push(row.passport_r2_key);
      }

      // Mark previous latest as superseded and wipe its PII/R2 references
      db.prepare(`UPDATE checkin_submissions SET is_latest = 0, purged_at = COALESCE(purged_at, ?) WHERE reservation_id = ? AND is_latest = 1`).run(
        nowIso,
        reservationId
      );
      db.prepare(
        `UPDATE checkin_guests
         SET full_name_enc = '[SUPERSEDED]',
             address_enc = '[SUPERSEDED]',
             contact_enc = '[SUPERSEDED]',
             passport_no_enc = NULL,
             passport_r2_key = NULL
         WHERE submission_id IN (SELECT id FROM checkin_submissions WHERE reservation_id = ?)`
      ).run(reservationId);
    }

    const insertSub = db
      .prepare(
        `INSERT INTO checkin_submissions (
           reservation_id, property_id, property_code, property_name, permit_no,
           reservation_no, checkin_date, checkout_date,
           version, is_latest, status, locale, reported_guest_count,
           consent_version, consent_accepted_at, idempotency_key,
           submitted_ip_hash, submitted_at, retain_until
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        reservationId,
        resRow.property_id,
        resRow.property_code,
        resRow.property_name,
        permitNo,
        resRow.reservation_no,
        resRow.checkin,
        resRow.checkout,
        version,
        locale,
        normalizedGuests.length,
        consentVersion,
        nowIso,
        idempotencyKey,
        deps.ipHash ?? null,
        nowIso,
        retainUntil
      );

    submissionId = Number(insertSub.lastInsertRowid);

    const insertGuest = db.prepare(
      `INSERT INTO checkin_guests (
         submission_id, guest_index, residency, nationality,
         full_name_enc, address_enc, contact_enc,
         passport_no_enc, passport_r2_key, passport_mime, passport_size_bytes
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (let i = 0; i < normalizedGuests.length; i++) {
      const g = normalizedGuests[i];
      const file = g.passportUploadId ? verifiedFiles.get(g.passportUploadId) : undefined;
      insertGuest.run(
        submissionId,
        i + 1,
        g.residency,
        g.nationality,
        encryptPii(g.fullName),
        encryptPii(g.address),
        encryptPii(g.contact),
        g.passportNo ? encryptPii(g.passportNo) : null,
        file?.r2Key ?? null,
        file?.mime ?? null,
        file?.sizeBytes ?? null
      );
    }

    for (const uploadId of tempByUploadId.keys()) {
      db.prepare(`UPDATE checkin_temp_uploads SET committed_at = ? WHERE id = ?`).run(nowIso, uploadId);
    }

    recordAudit(db, 'guest-checkin', 'checkin_submitted', 'reservation', reservationId, null, {
      submissionId,
      version,
      guestCount: normalizedGuests.length,
      passportCount: verifiedFiles.size,
      locale,
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Delete superseded R2 passport objects after commit (Fix #6)
  if (supersededR2Keys.length > 0 && r2) {
    for (const key of supersededR2Keys) {
      await r2.deleteObject(key).catch(() => {});
    }
  }

  // Fire non-blocking zero-PII email notification to host
  const sendFn = deps.sendEmail ?? (isCloudflareEmailConfigured() ? sendCloudflareReminderEmail : null);
  if (sendFn) {
    const fromAddr = (process.env.REMINDER_EMAIL_FROM || 'info@hokkaidoseasons.com').trim();
    const toAddr = (process.env.REMINDER_EMAIL_TO || 'hokkaidoseasons@gmail.com').trim();
    const subject = `[Check-In] ${resRow.property_name} · ${resRow.checkin} (${normalizedGuests.length} guests)`;
    const text = [
      `Guest Pre-Arrival Check-In Submitted (v${version})`,
      ``,
      `Property: ${resRow.property_name}`,
      `Stay: ${resRow.checkin} -> ${resRow.checkout}`,
      `Booking: ${resRow.reservation_no}`,
      `Guests submitted: ${normalizedGuests.length} (${verifiedFiles.size} passport file(s))`,
      ``,
      `Review in STR Ops: https://ops.hokkaidoseasons.com`,
    ].join('\n');
    const html = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:560px;color:#111827;line-height:1.5;">
        <p style="margin:0 0 12px;font-size:13px;color:#0f766e;font-weight:600;">Guest Pre-Arrival Check-In Submitted (v${version})</p>
        <table style="font-size:13px;color:#374151;border-collapse:collapse;">
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280;">Property</td><td><strong>${escapeHtml(resRow.property_name)}</strong></td></tr>
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280;">Stay</td><td>${escapeHtml(resRow.checkin)} → ${escapeHtml(resRow.checkout)}</td></tr>
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280;">Booking</td><td>${escapeHtml(resRow.reservation_no)}</td></tr>
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280;">Guests</td><td>${normalizedGuests.length} (${verifiedFiles.size} passport file(s))</td></tr>
        </table>
        <p style="margin:14px 0 0;font-size:12px;color:#6b7280;">Open <a href="https://ops.hokkaidoseasons.com">STR Ops</a> to review and verify.</p>
      </div>
    `.trim();
    void sendFn({ from: fromAddr, to: toAddr, subject, text, html }).catch(() => {});
  }

  return {
    submissionId,
    version,
    status: 'submitted',
    alreadySubmitted: false,
    retainUntil,
  };
}

/**
 * Daily retention, cancellation purge, date-sync, and orphan temp-upload sweep.
 * Fix #6 guarantees:
 *  - Purges ALL unpurged submission versions regardless of is_latest.
 *  - Counts 14-day cancellation purge from cancelled_detected_at (not submitted_at).
 */
export async function runCheckinRetentionAndCleanup(
  db: DatabaseSync,
  deps: { r2Client?: CheckinR2Client; nowMs?: number } = {}
): Promise<CheckinCleanupStats> {
  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const todayJst = todayJstDate(nowMs);
  const stats: CheckinCleanupStats = {
    cancelledStamped: 0,
    cancelledPurged: 0,
    datesUpdated: 0,
    expiredPurged: 0,
    orphansCleaned: 0,
    r2Deleted: 0,
  };

  let r2: CheckinR2Client | null = deps.r2Client ?? null;
  const getR2 = (): CheckinR2Client | null => {
    if (r2) return r2;
    try {
      r2 = createR2Client();
      return r2;
    } catch {
      return null;
    }
  };

  // 1a. Clear cancelled_detected_at if a briefly-cancelled booking returned to confirmed
  db.prepare(
    `UPDATE checkin_submissions
     SET cancelled_detected_at = NULL
     WHERE purged_at IS NULL
       AND cancelled_detected_at IS NOT NULL
       AND reservation_id IN (SELECT id FROM reservations WHERE status = 'confirmed')`
  ).run();

  // 1b. Stamp cancelled_detected_at on any unpurged submission whose linked reservation is now cancelled
  const stampRes = db
    .prepare(
      `UPDATE checkin_submissions
       SET cancelled_detected_at = ?
       WHERE purged_at IS NULL
         AND cancelled_detected_at IS NULL
         AND reservation_id IN (SELECT id FROM reservations WHERE status = 'cancelled')`
    )
    .run(nowIso);
  stats.cancelledStamped = Number(stampRes.changes || 0);

  // 2. Sync modified stay dates & recalculate retain_until + token expires_at for confirmed bookings
  const modified = db
    .prepare(
      `SELECT s.id, s.reservation_id, r.checkin, r.checkout
       FROM checkin_submissions s
       JOIN reservations r ON r.id = s.reservation_id
       WHERE s.purged_at IS NULL
         AND r.status = 'confirmed'
         AND (s.checkin_date != r.checkin OR s.checkout_date != r.checkout)`
    )
    .all() as Array<{ id: number; reservation_id: number; checkin: string; checkout: string }>;

  for (const row of modified) {
    const newRetain = computeRetainUntilIso(row.checkout);
    const newExp = computeTokenExpiresAtIso(row.checkout);
    db.prepare(
      `UPDATE checkin_submissions
       SET checkin_date = ?, checkout_date = ?, retain_until = ?
       WHERE id = ?`
    ).run(row.checkin, row.checkout, newRetain, row.id);
    db.prepare(`UPDATE checkin_tokens SET expires_at = ? WHERE reservation_id = ?`).run(newExp, row.reservation_id);
    stats.datesUpdated++;
  }

  // Helper to purge a list of submission IDs across ALL versions (regardless of is_latest)
  const purgeSubmissions = async (submissionIds: number[], reason: string): Promise<number> => {
    let count = 0;
    for (const subId of submissionIds) {
      const keys = db
        .prepare(`SELECT passport_r2_key FROM checkin_guests WHERE submission_id = ? AND passport_r2_key IS NOT NULL`)
        .all(subId) as Array<{ passport_r2_key: string }>;

      let r2Ok = true;
      if (keys.length > 0) {
        const client = getR2();
        if (!client) {
          r2Ok = false;
        } else {
          for (const k of keys) {
            try {
              await client.deleteObject(k.passport_r2_key);
              stats.r2Deleted++;
            } catch {
              r2Ok = false;
            }
          }
        }
      }
      if (!r2Ok) continue;

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `UPDATE checkin_guests
           SET full_name_enc = '[PURGED]',
               address_enc = '[PURGED]',
               contact_enc = '[PURGED]',
               passport_no_enc = NULL,
               passport_r2_key = NULL
           WHERE submission_id = ?`
        ).run(subId);
        db.prepare(`UPDATE checkin_submissions SET purged_at = ? WHERE id = ?`).run(nowIso, subId);
        recordAudit(db, 'checkin-retention', 'checkin_purged', 'checkin_submission', subId, null, { reason });
        db.exec('COMMIT');
        count++;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    return count;
  };

  // 3. Purge ALL unpurged submissions where cancelled_detected_at <= now - 14 days
  //    AND the linked reservation is still cancelled (or unlinked)
  const cancelCutoffIso = new Date(nowMs - CHECKIN_CANCELLED_PURGE_DAYS * 86_400_000).toISOString();
  const cancelledDue = db
    .prepare(
      `SELECT id FROM checkin_submissions
       WHERE purged_at IS NULL
         AND cancelled_detected_at IS NOT NULL
         AND cancelled_detected_at <= ?
         AND (
           reservation_id IS NULL
           OR reservation_id IN (SELECT id FROM reservations WHERE status = 'cancelled')
         )`
    )
    .all(cancelCutoffIso) as Array<{ id: number }>;

  stats.cancelledPurged = await purgeSubmissions(
    cancelledDue.map((r) => r.id),
    'cancelled_14d'
  );

  // 4. Purge ALL unpurged submissions where retain_until < todayJst (3yr + 30d)
  const expiredDue = db
    .prepare(
      `SELECT id FROM checkin_submissions
       WHERE purged_at IS NULL
         AND retain_until < ?`
    )
    .all(todayJst) as Array<{ id: number }>;

  stats.expiredPurged = await purgeSubmissions(
    expiredDue.map((r) => r.id),
    'retention_expired'
  );

  // 5. Sweep uncommitted temp uploads older than 2 hours.
  //    Only mark cleaned after R2 delete succeeds, and keep row for 24h via committed_at='orphan_deleted'
  //    so 2-hour sweeps cannot reset the 24h upload quota.
  const orphanCutoff = new Date(nowMs - CHECKIN_ORPHAN_TTL_MS).toISOString().replace('T', ' ').slice(0, 19);
  const orphans = db
    .prepare(
      `SELECT id, r2_key FROM checkin_temp_uploads
       WHERE committed_at IS NULL AND created_at <= ?`
    )
    .all(orphanCutoff) as Array<{ id: string; r2_key: string }>;

  for (const o of orphans) {
    const client = getR2();
    if (!client) continue;
    try {
      await client.deleteObject(o.r2_key);
      stats.r2Deleted++;
      db.prepare(`UPDATE checkin_temp_uploads SET committed_at = 'orphan_deleted' WHERE id = ?`).run(o.id);
      stats.orphansCleaned++;
    } catch {
      // Leave uncommitted so the next sweep retries R2 deletion cleanly
    }
  }

  // Prune old orphan tombstones beyond the 24h quota window (25h+)
  const pruneCutoff = new Date(nowMs - 25 * 3_600_000).toISOString().replace('T', ' ').slice(0, 19);
  db.prepare(
    `DELETE FROM checkin_temp_uploads
     WHERE committed_at = 'orphan_deleted' AND created_at <= ?`
  ).run(pruneCutoff);

  return stats;
}

// ============================================================================
// Phase 3: Authenticated Host Ops Service Functions & Statutory Register CSV
// ============================================================================

export interface HostCheckinGuest {
  id: number;
  guestIndex: number;
  residency: 'jp_resident' | 'non_resident';
  nationality: string;
  fullName: string;
  address: string;
  contact: string;
  passportNo: string | null;
  hasPassportFile: boolean;
  passportMime: string | null;
  passportSizeBytes: number | null;
}

export interface HostCheckinSubmission {
  id: number;
  version: number;
  status: 'submitted' | 'verified' | 'reopened';
  locale: string;
  reportedGuestCount: number;
  submittedAt: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  retainUntil: string;
  purgedAt: string | null;
  guests: HostCheckinGuest[];
}

export interface HostCheckinSummary {
  configured: boolean;
  reservationId: number;
  reservationStatus: string;
  status: 'none' | 'pending' | 'submitted' | 'verified' | 'reopened';
  checkinUrl: string | null;
  shortCode: string | null;
  expiresAt: string | null;
  tokenVersion: number | null;
  submission: HostCheckinSubmission | null;
}

function safeDecryptHostPii(val: string | null | undefined): string {
  if (!val) return '';
  if (val === '[PURGED]' || val === '[SUPERSEDED]') return val;
  try {
    return decryptPii(val);
  } catch {
    return '[UNREADABLE]';
  }
}

export function getHostCheckinSummary(
  db: DatabaseSync,
  reservationId: number,
  actorEmail?: string
): HostCheckinSummary | null {
  const res = db
    .prepare(`SELECT id, status, checkout, guest_lang FROM reservations WHERE id = ?`)
    .get(reservationId) as { id: number; status: string; checkout: string; guest_lang: string | null } | undefined;
  if (!res) return null;

  const configured = isCheckinCryptoConfigured();
  let checkinUrl: string | null = null;
  let shortCode: string | null = null;
  let expiresAt: string | null = null;
  let tokenVersion: number | null = null;

  const tok = db
    .prepare(
      `SELECT token_version, short_code, expires_at, revoked_at
       FROM checkin_tokens
       WHERE reservation_id = ?`
    )
    .get(reservationId) as
    | { token_version: number; short_code: string; expires_at: string; revoked_at: string | null }
    | undefined;

  if (configured && tok && !tok.revoked_at && res.status === 'confirmed') {
    const rawToken = deriveCheckinToken(reservationId, tok.token_version);
    const guestLang = res.guest_lang && ALLOWED_LOCALES.has(res.guest_lang) ? res.guest_lang : 'en';
    checkinUrl = `${getCheckinBaseUrl()}/c/${rawToken}?lang=${encodeURIComponent(guestLang)}`;
    shortCode = tok.short_code;
    expiresAt = tok.expires_at;
    tokenVersion = tok.token_version;
  }

  const latest = db
    .prepare(
      `SELECT id, version, status, locale, reported_guest_count, submitted_at,
              verified_by, verified_at, retain_until, purged_at
       FROM checkin_submissions
       WHERE reservation_id = ? AND is_latest = 1`
    )
    .get(reservationId) as
    | {
        id: number;
        version: number;
        status: 'submitted' | 'verified' | 'reopened';
        locale: string;
        reported_guest_count: number;
        submitted_at: string;
        verified_by: string | null;
        verified_at: string | null;
        retain_until: string;
        purged_at: string | null;
      }
    | undefined;

  let submission: HostCheckinSubmission | null = null;
  if (latest) {
    const guestRows = db
      .prepare(
        `SELECT id, guest_index, residency, nationality,
                full_name_enc, address_enc, contact_enc,
                passport_no_enc, passport_r2_key, passport_mime, passport_size_bytes
         FROM checkin_guests
         WHERE submission_id = ?
         ORDER BY guest_index ASC`
      )
      .all(latest.id) as Array<{
      id: number;
      guest_index: number;
      residency: 'jp_resident' | 'non_resident';
      nationality: string;
      full_name_enc: string;
      address_enc: string;
      contact_enc: string;
      passport_no_enc: string | null;
      passport_r2_key: string | null;
      passport_mime: string | null;
      passport_size_bytes: number | null;
    }>;

    submission = {
      id: latest.id,
      version: latest.version,
      status: latest.status,
      locale: latest.locale,
      reportedGuestCount: latest.reported_guest_count,
      submittedAt: latest.submitted_at,
      verifiedBy: latest.verified_by,
      verifiedAt: latest.verified_at,
      retainUntil: latest.retain_until,
      purgedAt: latest.purged_at,
      guests: guestRows.map((g) => ({
        id: g.id,
        guestIndex: g.guest_index,
        residency: g.residency,
        nationality: g.nationality,
        fullName: configured ? safeDecryptHostPii(g.full_name_enc) : '[LOCKED]',
        address: configured ? safeDecryptHostPii(g.address_enc) : '[LOCKED]',
        contact: configured ? safeDecryptHostPii(g.contact_enc) : '[LOCKED]',
        passportNo: g.passport_no_enc
          ? configured
            ? safeDecryptHostPii(g.passport_no_enc)
            : '[LOCKED]'
          : null,
        hasPassportFile: Boolean(g.passport_r2_key),
        passportMime: g.passport_mime,
        passportSizeBytes: g.passport_size_bytes,
      })),
    };

    if (actorEmail) {
      recordAudit(db, actorEmail, 'checkin_viewed', 'reservation', reservationId, null, {
        submissionId: latest.id,
      });
    }
  }

  const status: HostCheckinSummary['status'] = latest
    ? latest.status
    : checkinUrl
      ? 'pending'
      : 'none';

  return {
    configured,
    reservationId,
    reservationStatus: res.status,
    status,
    checkinUrl,
    shortCode,
    expiresAt,
    tokenVersion,
    submission,
  };
}

export function verifyCheckinSubmission(
  db: DatabaseSync,
  reservationId: number,
  actorEmail: string,
  nowMs = Date.now()
): { submissionId: number; status: 'verified'; verifiedAt: string } {
  const latest = db
    .prepare(
      `SELECT id, status, purged_at
       FROM checkin_submissions
       WHERE reservation_id = ? AND is_latest = 1`
    )
    .get(reservationId) as { id: number; status: string; purged_at: string | null } | undefined;

  if (!latest || latest.purged_at) {
    throw new CheckinHttpError(404, 'NO_SUBMISSION', 'No active check-in submission found.');
  }

  const nowIso = new Date(nowMs).toISOString();
  db.prepare(
    `UPDATE checkin_submissions
     SET status = 'verified', verified_by = ?, verified_at = ?
     WHERE id = ?`
  ).run(actorEmail, nowIso, latest.id);

  recordAudit(db, actorEmail, 'checkin_verified', 'reservation', reservationId, null, {
    submissionId: latest.id,
  });

  return { submissionId: latest.id, status: 'verified', verifiedAt: nowIso };
}

export interface HostGuestEditInput {
  id: number;
  fullName: string;
  residency: 'jp_resident' | 'non_resident';
  address: string;
  contact: string;
}

function applyHostGuestUpdates(
  db: DatabaseSync,
  submission: {
    id: number;
    reservation_id: number | null;
    property_id: number | null;
    status: string;
    checkout_date: string;
  },
  guests: HostGuestEditInput[],
  actorEmail: string,
  options: { actorRole?: 'owner' | 'manager' | 'cleaner'; nowMs?: number } = {}
): { submissionId: number; reservationId: number | null; propertyId: number | null; updatedCount: number; changedFields: string[] } {
  getCheckinPiiKey();

  const nowMs = options.nowMs ?? Date.now();
  const actorRole = options.actorRole ?? 'owner';
  const isPastCheckout = submission.checkout_date < todayJstDate(nowMs);
  if (actorRole !== 'owner' && (submission.status === 'verified' || isPastCheckout)) {
    throw new CheckinHttpError(
      403,
      'OWNER_ONLY_EDIT',
      'Only the owner can edit verified or past-checkout guest records.'
    );
  }

  if (!Array.isArray(guests) || guests.length === 0) {
    throw new CheckinHttpError(400, 'INVALID_GUESTS', 'At least one guest record is required.');
  }

  const existingRows = db
    .prepare(
      `SELECT id, residency, full_name_enc, address_enc, contact_enc
       FROM checkin_guests
       WHERE submission_id = ?`
    )
    .all(submission.id) as Array<{
    id: number;
    residency: string;
    full_name_enc: string;
    address_enc: string;
    contact_enc: string;
  }>;
  const existingById = new Map(existingRows.map((r) => [r.id, r]));

  const validated: Array<{
    id: number;
    fullName: string;
    residency: 'jp_resident' | 'non_resident';
    address: string;
    contact: string;
  }> = [];
  const changedFieldSet = new Set<string>();

  for (const item of guests) {
    const guestId = Number(item?.id);
    const prev = Number.isInteger(guestId) ? existingById.get(guestId) : undefined;
    if (!prev) {
      throw new CheckinHttpError(400, 'INVALID_GUEST_ID', 'Guest record does not belong to this submission.');
    }
    const residency = item.residency;
    if (residency !== 'jp_resident' && residency !== 'non_resident') {
      throw new CheckinHttpError(400, 'INVALID_RESIDENCY', 'Invalid residency status.');
    }
    const fullName = String(item.fullName || '').trim();
    const address = String(item.address || '').trim();
    const contact = normalizeContactInput(String(item.contact || ''));
    if (!fullName || fullName.length > 120) {
      throw new CheckinHttpError(400, 'INVALID_NAME', 'Guest full name must be 1 to 120 characters.');
    }
    if (!address || address.length > 300) {
      throw new CheckinHttpError(400, 'INVALID_ADDRESS', 'Guest address must be 1 to 300 characters.');
    }
    if (!contact || contact.length > 120) {
      throw new CheckinHttpError(400, 'INVALID_CONTACT', 'Guest contact must be 1 to 120 characters.');
    }

    if (prev.residency !== residency) changedFieldSet.add('residency');
    if (safeDecryptHostPii(prev.full_name_enc) !== fullName) changedFieldSet.add('fullName');
    if (safeDecryptHostPii(prev.address_enc) !== address) changedFieldSet.add('address');
    if (safeDecryptHostPii(prev.contact_enc) !== contact) changedFieldSet.add('contact');

    validated.push({ id: guestId, fullName, residency, address, contact });
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const updateStmt = db.prepare(
      `UPDATE checkin_guests
       SET residency = ?,
           full_name_enc = ?,
           address_enc = ?,
           contact_enc = ?
       WHERE id = ? AND submission_id = ?`
    );
    for (const g of validated) {
      updateStmt.run(
        g.residency,
        encryptPii(g.fullName),
        encryptPii(g.address),
        encryptPii(g.contact),
        g.id,
        submission.id
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }

  const changedFields = Array.from(changedFieldSet).sort();
  recordAudit(
    db,
    actorEmail,
    'checkin_guests_edited',
    submission.reservation_id ? 'reservation' : 'checkin_submission',
    submission.reservation_id ?? submission.id,
    null,
    {
      submissionId: submission.id,
      updatedCount: validated.length,
      changedFields,
    }
  );

  return {
    submissionId: submission.id,
    reservationId: submission.reservation_id,
    propertyId: submission.property_id,
    updatedCount: validated.length,
    changedFields,
  };
}

export function updateHostCheckinGuests(
  db: DatabaseSync,
  reservationId: number,
  guests: HostGuestEditInput[],
  actorEmail: string,
  options: { actorRole?: 'owner' | 'manager' | 'cleaner'; nowMs?: number } = {}
): { submissionId: number; updatedCount: number; changedFields: string[] } {
  const latest = db
    .prepare(
      `SELECT id, reservation_id, property_id, status, checkout_date, purged_at
       FROM checkin_submissions
       WHERE reservation_id = ? AND is_latest = 1`
    )
    .get(reservationId) as
    | {
        id: number;
        reservation_id: number | null;
        property_id: number | null;
        status: string;
        checkout_date: string;
        purged_at: string | null;
      }
    | undefined;

  if (!latest || latest.purged_at) {
    throw new CheckinHttpError(404, 'NO_SUBMISSION', 'No active check-in submission found.');
  }

  const res = applyHostGuestUpdates(db, latest, guests, actorEmail, options);
  return { submissionId: res.submissionId, updatedCount: res.updatedCount, changedFields: res.changedFields };
}

export function reopenCheckinSubmission(
  db: DatabaseSync,
  reservationId: number,
  actorEmail: string
): { submissionId: number; status: 'reopened' } {
  const latest = db
    .prepare(
      `SELECT id, status, purged_at
       FROM checkin_submissions
       WHERE reservation_id = ? AND is_latest = 1`
    )
    .get(reservationId) as { id: number; status: string; purged_at: string | null } | undefined;

  if (!latest || latest.purged_at) {
    throw new CheckinHttpError(404, 'NO_SUBMISSION', 'No active check-in submission found.');
  }

  db.prepare(
    `UPDATE checkin_submissions
     SET status = 'reopened', verified_by = NULL, verified_at = NULL
     WHERE id = ?`
  ).run(latest.id);

  recordAudit(db, actorEmail, 'checkin_reopened', 'reservation', reservationId, null, {
    submissionId: latest.id,
  });

  return { submissionId: latest.id, status: 'reopened' };
}

export function getHostPassportFileMeta(
  db: DatabaseSync,
  reservationId: number,
  guestId: number
): { r2Key: string; mime: string; sizeBytes: number; fileName: string; submissionId: number } | null {
  const row = db
    .prepare(
      `SELECT g.passport_r2_key, g.passport_mime, g.passport_size_bytes, g.guest_index,
              s.id AS submission_id, s.reservation_no, s.purged_at
       FROM checkin_guests g
       JOIN checkin_submissions s ON s.id = g.submission_id
       WHERE g.id = ? AND s.reservation_id = ? AND s.is_latest = 1`
    )
    .get(guestId, reservationId) as
    | {
        passport_r2_key: string | null;
        passport_mime: string | null;
        passport_size_bytes: number | null;
        guest_index: number;
        submission_id: number;
        reservation_no: string;
        purged_at: string | null;
      }
    | undefined;

  if (!row || row.purged_at || !row.passport_r2_key) return null;

  const mime = row.passport_mime || 'application/octet-stream';
  const ext = mimeToExt(mime);
  const safeRef = row.reservation_no.replace(/[^A-Za-z0-9_-]/g, '_');
  return {
    r2Key: row.passport_r2_key,
    mime,
    sizeBytes: row.passport_size_bytes || 0,
    fileName: `passport-${safeRef}-guest${row.guest_index}.${ext}`,
    submissionId: row.submission_id,
  };
}

function escapeCsvCell(value: string | number | null | undefined): string {
  let s = String(value ?? '');
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Exports Japan Ryokan-gyo Law statutory guest register as UTF-8 BOM CSV for Public Health Center audits.
 * Only includes latest unpurged non-cancelled submissions; respects property-level access control.
 */
export function exportStatutoryRegisterCsv(
  db: DatabaseSync,
  options: {
    propertyId?: number | null;
    fromDate?: string | null;
    toDate?: string | null;
    status?: 'submitted' | 'verified' | null;
    allowedPropertyIds?: number[] | null;
  } = {}
): string {
  getCheckinPiiKey();

  const where: string[] = [
    's.is_latest = 1',
    's.purged_at IS NULL',
    's.cancelled_detected_at IS NULL',
  ];
  const params: Array<string | number> = [];

  if (options.propertyId) {
    where.push('s.property_id = ?');
    params.push(options.propertyId);
  }
  if (options.fromDate) {
    where.push('s.checkin_date >= ?');
    params.push(options.fromDate);
  }
  if (options.toDate) {
    where.push('s.checkin_date <= ?');
    params.push(options.toDate);
  }
  if (options.status === 'submitted' || options.status === 'verified') {
    where.push('s.status = ?');
    params.push(options.status);
  }
  if (Array.isArray(options.allowedPropertyIds)) {
    if (options.allowedPropertyIds.length === 0) {
      where.push('1 = 0');
    } else {
      const placeholders = options.allowedPropertyIds.map(() => '?').join(',');
      where.push(`s.property_id IN (${placeholders})`);
      params.push(...options.allowedPropertyIds);
    }
  }

  const rows = db
    .prepare(
      `SELECT s.property_name, s.permit_no, s.reservation_no, s.checkin_date, s.checkout_date,
              s.status, s.submitted_at, s.verified_by, s.retain_until,
              g.guest_index, g.residency, g.nationality,
              g.full_name_enc, g.address_enc, g.contact_enc,
              g.passport_no_enc, g.passport_r2_key
       FROM checkin_submissions s
       JOIN checkin_guests g ON g.submission_id = s.id
       WHERE ${where.join(' AND ')}
       ORDER BY s.checkin_date DESC, s.id DESC, g.guest_index ASC`
    )
    .all(...params) as Array<{
    property_name: string;
    permit_no: string;
    reservation_no: string;
    checkin_date: string;
    checkout_date: string;
    status: string;
    submitted_at: string;
    verified_by: string | null;
    retain_until: string;
    guest_index: number;
    residency: string;
    nationality: string;
    full_name_enc: string;
    address_enc: string;
    contact_enc: string;
    passport_no_enc: string | null;
    passport_r2_key: string | null;
  }>;

  const headers = [
    'Property',
    'Permit No',
    'Booking Ref',
    'Check-In',
    'Check-Out',
    'Status',
    'Submitted At',
    'Verified By',
    'Guest #',
    'Residency',
    'Nationality',
    'Full Name',
    'Address',
    'Contact',
    'Passport No',
    'Passport Copy On File',
    'Retain Until',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.property_name,
        r.permit_no,
        r.reservation_no,
        r.checkin_date,
        r.checkout_date,
        r.status,
        r.submitted_at,
        r.verified_by || '',
        r.guest_index,
        r.residency === 'jp_resident' ? 'Resident in Japan' : 'Overseas Visitor',
        r.nationality || (r.passport_r2_key ? 'See Passport Copy' : ''),
        safeDecryptHostPii(r.full_name_enc),
        safeDecryptHostPii(r.address_enc),
        safeDecryptHostPii(r.contact_enc),
        r.passport_no_enc ? safeDecryptHostPii(r.passport_no_enc) : r.passport_r2_key ? 'See Passport Copy' : '',
        r.passport_r2_key ? 'Yes' : 'No',
        r.retain_until,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

// ============================================================================
// Reports -> Register (Submission-Keyed 3-Year Past Check-In & Passport Viewer)
// ============================================================================

export const REGISTER_SEARCH_SCAN_CAP = 10_000;

export interface HostRegisterListItem {
  submissionId: number;
  reservationId: number | null;
  propertyId: number | null;
  propertyCode: string;
  propertyName: string;
  reservationNo: string;
  checkinDate: string;
  checkoutDate: string;
  status: 'submitted' | 'verified' | 'reopened';
  guestCount: number;
  leadGuestName: string;
  passportsUploaded: number;
  passportsRequired: number;
  submittedAt: string;
  retainUntil: string;
}

export interface HostRegisterListResult {
  items: HostRegisterListItem[];
  total: number;
  page: number;
  pageSize: number;
  truncated: boolean;
}

export interface HostRegisterSubmissionDetail {
  submissionId: number;
  reservationId: number | null;
  propertyId: number | null;
  propertyCode: string;
  propertyName: string;
  permitNo: string;
  reservationNo: string;
  checkinDate: string;
  checkoutDate: string;
  version: number;
  status: 'submitted' | 'verified' | 'reopened';
  reportedGuestCount: number;
  submittedAt: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  retainUntil: string;
  canEdit: boolean;
  guests: HostCheckinGuest[];
}

function assertSubmissionPropertyScope(
  propertyId: number | null,
  actorRole: 'owner' | 'manager' | 'cleaner',
  allowedPropertyIds: number[] | null
): void {
  if (actorRole === 'cleaner') {
    throw new CheckinHttpError(403, 'FORBIDDEN', 'Forbidden');
  }
  if (actorRole === 'owner') return;
  if (!propertyId || !Array.isArray(allowedPropertyIds) || !allowedPropertyIds.includes(propertyId)) {
    throw new CheckinHttpError(403, 'FORBIDDEN', 'You do not have access to this property record.');
  }
}

/**
 * Paginated 3-year Guest Register list for Reports -> Register.
 * - Excludes purged, superseded, and cancelled bookings.
 * - Fast path (no search): LIMIT/OFFSET in SQL using idx_checkin_sub_register, decrypts lead guest only.
 * - Search path (q >= 2 chars): checks reservation_no before decrypting guests, scans up to 10,000 rows.
 */
export function listHostCheckinRegister(
  db: DatabaseSync,
  options: {
    propertyId?: number | null;
    fromDate?: string | null;
    toDate?: string | null;
    status?: 'submitted' | 'verified' | null;
    q?: string | null;
    page?: number;
    pageSize?: number;
    allowedPropertyIds?: number[] | null;
  } = {}
): HostRegisterListResult {
  getCheckinPiiKey();

  const page = Math.max(1, Math.floor(Number(options.page) || 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(options.pageSize) || 50)));
  const qRaw = String(options.q || '').trim();
  const qLower = qRaw.length >= 2 ? qRaw.toLowerCase() : '';

  if (Array.isArray(options.allowedPropertyIds) && options.allowedPropertyIds.length === 0) {
    return { items: [], total: 0, page, pageSize, truncated: false };
  }

  const where: string[] = [
    's.is_latest = 1',
    's.purged_at IS NULL',
    's.cancelled_detected_at IS NULL',
  ];
  const params: Array<string | number> = [];

  if (options.propertyId) {
    where.push('s.property_id = ?');
    params.push(options.propertyId);
  }
  if (options.fromDate) {
    where.push('s.checkin_date >= ?');
    params.push(options.fromDate);
  }
  if (options.toDate) {
    where.push('s.checkin_date <= ?');
    params.push(options.toDate);
  }
  if (options.status === 'submitted' || options.status === 'verified') {
    where.push('s.status = ?');
    params.push(options.status);
  }
  if (Array.isArray(options.allowedPropertyIds)) {
    const placeholders = options.allowedPropertyIds.map(() => '?').join(',');
    where.push(`s.property_id IN (${placeholders})`);
    params.push(...options.allowedPropertyIds);
  }

  const whereSql = where.join(' AND ');

  type SubRow = {
    id: number;
    reservation_id: number | null;
    property_id: number | null;
    property_code: string;
    property_name: string;
    reservation_no: string;
    checkin_date: string;
    checkout_date: string;
    status: 'submitted' | 'verified' | 'reopened';
    reported_guest_count: number;
    submitted_at: string;
    retain_until: string;
  };

  const hydratePageRows = (subRows: SubRow[]): HostRegisterListItem[] => {
    if (subRows.length === 0) return [];
    const ids = subRows.map((s) => s.id);
    const ph = ids.map(() => '?').join(',');

    const aggRows = db
      .prepare(
        `SELECT submission_id,
                COUNT(*) AS guest_count,
                SUM(CASE WHEN residency = 'non_resident' THEN 1 ELSE 0 END) AS passports_required,
                SUM(CASE WHEN passport_r2_key IS NOT NULL THEN 1 ELSE 0 END) AS passports_uploaded
         FROM checkin_guests
         WHERE submission_id IN (${ph})
         GROUP BY submission_id`
      )
      .all(...ids) as Array<{
      submission_id: number;
      guest_count: number;
      passports_required: number;
      passports_uploaded: number;
    }>;
    const aggBySub = new Map(aggRows.map((r) => [r.submission_id, r]));

    const leadRows = db
      .prepare(
        `SELECT submission_id, full_name_enc
         FROM checkin_guests
         WHERE submission_id IN (${ph}) AND guest_index = 1`
      )
      .all(...ids) as Array<{ submission_id: number; full_name_enc: string }>;
    const leadBySub = new Map(leadRows.map((r) => [r.submission_id, safeDecryptHostPii(r.full_name_enc)]));

    return subRows.map((s) => {
      const agg = aggBySub.get(s.id);
      return {
        submissionId: s.id,
        reservationId: s.reservation_id,
        propertyId: s.property_id,
        propertyCode: s.property_code,
        propertyName: s.property_name,
        reservationNo: s.reservation_no,
        checkinDate: s.checkin_date,
        checkoutDate: s.checkout_date,
        status: s.status,
        guestCount: agg?.guest_count ?? s.reported_guest_count,
        leadGuestName: leadBySub.get(s.id) || '—',
        passportsUploaded: agg?.passports_uploaded ?? 0,
        passportsRequired: agg?.passports_required ?? 0,
        submittedAt: s.submitted_at,
        retainUntil: s.retain_until,
      };
    });
  };

  // Fast path: no search query -> pure SQL pagination + <=50 lead-guest decrypts (<1ms)
  if (!qLower) {
    const countRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM checkin_submissions s WHERE ${whereSql}`)
      .get(...params) as { cnt: number };
    const total = countRow?.cnt ?? 0;
    const offset = (page - 1) * pageSize;

    const subRows = db
      .prepare(
        `SELECT s.id, s.reservation_id, s.property_id, s.property_code, s.property_name,
                s.reservation_no, s.checkin_date, s.checkout_date, s.status,
                s.reported_guest_count, s.submitted_at, s.retain_until
         FROM checkin_submissions s
         WHERE ${whereSql}
         ORDER BY s.checkin_date DESC, s.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as SubRow[];

    return {
      items: hydratePageRows(subRows),
      total,
      page,
      pageSize,
      truncated: false,
    };
  }

  // Smart search path (q >= 2 chars): scan up to 10,000 rows, check reservation_no before decrypting guests
  const scanned = db
    .prepare(
      `SELECT s.id, s.reservation_id, s.property_id, s.property_code, s.property_name,
              s.reservation_no, s.checkin_date, s.checkout_date, s.status,
              s.reported_guest_count, s.submitted_at, s.retain_until
       FROM checkin_submissions s
       WHERE ${whereSql}
       ORDER BY s.checkin_date DESC, s.id DESC
       LIMIT ?`
    )
    .all(...params, REGISTER_SEARCH_SCAN_CAP + 1) as SubRow[];

  const truncated = scanned.length > REGISTER_SEARCH_SCAN_CAP;
  const candidates = truncated ? scanned.slice(0, REGISTER_SEARCH_SCAN_CAP) : scanned;

  const matched: SubRow[] = [];
  const guestNameStmt = db.prepare(
    `SELECT full_name_enc FROM checkin_guests WHERE submission_id = ? ORDER BY guest_index ASC`
  );

  for (const s of candidates) {
    if (s.reservation_no.toLowerCase().includes(qLower)) {
      matched.push(s);
      continue;
    }
    const gRows = guestNameStmt.all(s.id) as Array<{ full_name_enc: string }>;
    let found = false;
    for (const g of gRows) {
      if (safeDecryptHostPii(g.full_name_enc).toLowerCase().includes(qLower)) {
        found = true;
        break;
      }
    }
    if (found) matched.push(s);
  }

  const total = matched.length;
  const offset = (page - 1) * pageSize;
  const pageRows = matched.slice(offset, offset + pageSize);

  return {
    items: hydratePageRows(pageRows),
    total,
    page,
    pageSize,
    truncated,
  };
}

export function getHostCheckinSubmissionById(
  db: DatabaseSync,
  submissionId: number,
  actorEmail?: string,
  options: {
    actorRole?: 'owner' | 'manager' | 'cleaner';
    allowedPropertyIds?: number[] | null;
    nowMs?: number;
  } = {}
): HostRegisterSubmissionDetail | null {
  getCheckinPiiKey();

  const row = db
    .prepare(
      `SELECT id, reservation_id, property_id, property_code, property_name, permit_no,
              reservation_no, checkin_date, checkout_date, version, status,
              reported_guest_count, submitted_at, verified_by, verified_at, retain_until
       FROM checkin_submissions
       WHERE id = ? AND is_latest = 1 AND purged_at IS NULL`
    )
    .get(submissionId) as
    | {
        id: number;
        reservation_id: number | null;
        property_id: number | null;
        property_code: string;
        property_name: string;
        permit_no: string;
        reservation_no: string;
        checkin_date: string;
        checkout_date: string;
        version: number;
        status: 'submitted' | 'verified' | 'reopened';
        reported_guest_count: number;
        submitted_at: string;
        verified_by: string | null;
        verified_at: string | null;
        retain_until: string;
      }
    | undefined;

  if (!row) return null;

  const actorRole = options.actorRole ?? 'owner';
  assertSubmissionPropertyScope(row.property_id, actorRole, options.allowedPropertyIds ?? null);

  const guestRows = db
    .prepare(
      `SELECT id, guest_index, residency, nationality,
              full_name_enc, address_enc, contact_enc, passport_no_enc,
              passport_r2_key, passport_mime, passport_size_bytes
       FROM checkin_guests
       WHERE submission_id = ?
       ORDER BY guest_index ASC`
    )
    .all(row.id) as Array<{
    id: number;
    guest_index: number;
    residency: 'jp_resident' | 'non_resident';
    nationality: string;
    full_name_enc: string;
    address_enc: string;
    contact_enc: string;
    passport_no_enc: string | null;
    passport_r2_key: string | null;
    passport_mime: string | null;
    passport_size_bytes: number | null;
  }>;

  const guests: HostCheckinGuest[] = guestRows.map((g) => ({
    id: g.id,
    guestIndex: g.guest_index,
    residency: g.residency,
    nationality: g.nationality,
    fullName: safeDecryptHostPii(g.full_name_enc),
    address: safeDecryptHostPii(g.address_enc),
    contact: safeDecryptHostPii(g.contact_enc),
    passportNo: g.passport_no_enc ? safeDecryptHostPii(g.passport_no_enc) : null,
    hasPassportFile: Boolean(g.passport_r2_key),
    passportMime: g.passport_mime,
    passportSizeBytes: g.passport_size_bytes,
  }));

  if (actorEmail) {
    recordAudit(
      db,
      actorEmail,
      'checkin_viewed',
      row.reservation_id ? 'reservation' : 'checkin_submission',
      row.reservation_id ?? row.id,
      null,
      { submissionId: row.id, guestCount: guests.length }
    );
  }

  const nowMs = options.nowMs ?? Date.now();
  const isPastCheckout = row.checkout_date < todayJstDate(nowMs);
  const canEdit = actorRole === 'owner' || (row.status !== 'verified' && !isPastCheckout);

  return {
    submissionId: row.id,
    reservationId: row.reservation_id,
    propertyId: row.property_id,
    propertyCode: row.property_code,
    propertyName: row.property_name,
    permitNo: row.permit_no,
    reservationNo: row.reservation_no,
    checkinDate: row.checkin_date,
    checkoutDate: row.checkout_date,
    version: row.version,
    status: row.status,
    reportedGuestCount: row.reported_guest_count,
    submittedAt: row.submitted_at,
    verifiedBy: row.verified_by,
    verifiedAt: row.verified_at,
    retainUntil: row.retain_until,
    canEdit,
    guests,
  };
}

export function verifyCheckinSubmissionById(
  db: DatabaseSync,
  submissionId: number,
  actorEmail: string,
  options: {
    actorRole?: 'owner' | 'manager' | 'cleaner';
    allowedPropertyIds?: number[] | null;
    nowMs?: number;
  } = {}
): { submissionId: number; reservationId: number | null; propertyId: number | null; status: 'verified'; verifiedAt: string } {
  const row = db
    .prepare(
      `SELECT id, reservation_id, property_id
       FROM checkin_submissions
       WHERE id = ? AND is_latest = 1 AND purged_at IS NULL`
    )
    .get(submissionId) as { id: number; reservation_id: number | null; property_id: number | null } | undefined;

  if (!row) {
    throw new CheckinHttpError(404, 'NO_SUBMISSION', 'No active check-in submission found.');
  }

  assertSubmissionPropertyScope(row.property_id, options.actorRole ?? 'owner', options.allowedPropertyIds ?? null);

  const nowIso = new Date(options.nowMs ?? Date.now()).toISOString();
  db.prepare(
    `UPDATE checkin_submissions
     SET status = 'verified', verified_by = ?, verified_at = ?
     WHERE id = ?`
  ).run(actorEmail, nowIso, row.id);

  recordAudit(
    db,
    actorEmail,
    'checkin_verified',
    row.reservation_id ? 'reservation' : 'checkin_submission',
    row.reservation_id ?? row.id,
    null,
    { submissionId: row.id }
  );

  return {
    submissionId: row.id,
    reservationId: row.reservation_id,
    propertyId: row.property_id,
    status: 'verified',
    verifiedAt: nowIso,
  };
}

export function updateHostCheckinGuestsById(
  db: DatabaseSync,
  submissionId: number,
  guests: HostGuestEditInput[],
  actorEmail: string,
  options: {
    actorRole?: 'owner' | 'manager' | 'cleaner';
    allowedPropertyIds?: number[] | null;
    nowMs?: number;
  } = {}
): { submissionId: number; reservationId: number | null; propertyId: number | null; updatedCount: number; changedFields: string[] } {
  const row = db
    .prepare(
      `SELECT id, reservation_id, property_id, status, checkout_date
       FROM checkin_submissions
       WHERE id = ? AND is_latest = 1 AND purged_at IS NULL`
    )
    .get(submissionId) as
    | {
        id: number;
        reservation_id: number | null;
        property_id: number | null;
        status: string;
        checkout_date: string;
      }
    | undefined;

  if (!row) {
    throw new CheckinHttpError(404, 'NO_SUBMISSION', 'No active check-in submission found.');
  }

  assertSubmissionPropertyScope(row.property_id, options.actorRole ?? 'owner', options.allowedPropertyIds ?? null);

  return applyHostGuestUpdates(db, row, guests, actorEmail, {
    actorRole: options.actorRole ?? 'owner',
    nowMs: options.nowMs,
  });
}

export function getHostPassportFileMetaBySubmission(
  db: DatabaseSync,
  submissionId: number,
  guestId: number,
  options: {
    actorRole?: 'owner' | 'manager' | 'cleaner';
    allowedPropertyIds?: number[] | null;
  } = {}
): {
  r2Key: string;
  mime: string;
  sizeBytes: number;
  fileName: string;
  submissionId: number;
  reservationId: number | null;
} | null {
  const row = db
    .prepare(
      `SELECT g.passport_r2_key, g.passport_mime, g.passport_size_bytes, g.guest_index,
              s.id AS submission_id, s.reservation_id, s.property_id, s.reservation_no, s.purged_at
       FROM checkin_guests g
       JOIN checkin_submissions s ON s.id = g.submission_id
       WHERE g.id = ? AND s.id = ? AND s.is_latest = 1 AND s.purged_at IS NULL`
    )
    .get(guestId, submissionId) as
    | {
        passport_r2_key: string | null;
        passport_mime: string | null;
        passport_size_bytes: number | null;
        guest_index: number;
        submission_id: number;
        reservation_id: number | null;
        property_id: number | null;
        reservation_no: string;
        purged_at: string | null;
      }
    | undefined;

  if (!row) return null;

  assertSubmissionPropertyScope(row.property_id, options.actorRole ?? 'owner', options.allowedPropertyIds ?? null);

  if (!row.passport_r2_key) return null;

  const mime = row.passport_mime || 'application/octet-stream';
  const ext = mimeToExt(mime);
  const safeRef = row.reservation_no.replace(/[^A-Za-z0-9_-]/g, '_');
  return {
    r2Key: row.passport_r2_key,
    mime,
    sizeBytes: row.passport_size_bytes || 0,
    fileName: `passport-${safeRef}-guest${row.guest_index}.${ext}`,
    submissionId: row.submission_id,
    reservationId: row.reservation_id,
  };
}

