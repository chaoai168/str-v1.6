import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { NextRequest } from 'next/server';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import {
  CheckinHttpError,
  createPresignedPassportUpload,
  ensureCheckinTokenForReservation,
  exchangeCheckinToken,
  getPublicCheckinSession,
  resetCheckinRateLimitsForTest,
  rotateCheckinTokenForReservation,
  runCheckinRetentionAndCleanup,
  submitGuestCheckin,
} from '../src/lib/services/checkin';
import { renderFaqForReservation } from '../src/lib/services/kb';
import {
  assertPublicCheckinCsrf,
  buildCheckinSessionCookieOptions,
  CheckinCsrfError,
  CheckinNotConfiguredError,
  computeRetainUntilIso,
  decryptPii,
  deriveCheckinToken,
  detectMagicBytesMime,
  encryptPii,
  getCheckinPiiKey,
  getCheckinTokenSecret,
  hashCheckinToken,
  signCheckinSessionCookie,
  verifyCheckinSessionCookie,
} from '../src/lib/services/checkin-crypto';
import {
  createR2Client,
  type CheckinR2Client,
  type HeadObjectResult,
  type PresignPutInput,
  type PresignPutResult,
} from '../src/lib/services/r2-client';
import { buildReservationTemplateVars } from '../src/lib/services/templates';
import { middleware, normalizeRequestHost } from '../src/middleware';
import type { PropertyRecord } from '../src/lib/types';

const TEST_PII_KEY_HEX = crypto.randomBytes(32).toString('hex');
const TEST_TOKEN_SECRET = 'test-checkin-token-secret-at-least-32-bytes-long-012345';

const VALID_JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const VALID_PDF_HEADER = Buffer.from('%PDF-1.7\n%fake\n', 'utf8');
const INVALID_HTML_HEADER = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');

class MockR2Client implements CheckinR2Client {
  objects = new Map<string, { body: Buffer; contentType: string; size: number }>();
  deletedKeys: string[] = [];

  presignPut(input: PresignPutInput): PresignPutResult {
    return {
      url: `https://mock-r2.local/bucket/${input.key}?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost`,
      headers: {
        'Content-Type': input.contentType,
        'Content-Length': String(input.contentLength),
      },
      expiresAt: new Date((input.now ?? new Date()).getTime() + 300_000).toISOString(),
    };
  }

  putMockObject(key: string, body: Buffer, contentType: string, size = 2048) {
    this.objects.set(key, { body, contentType, size });
  }

  async headObject(key: string): Promise<HeadObjectResult> {
    const obj = this.objects.get(key);
    if (!obj) return { exists: false, contentLength: null, contentType: null };
    return { exists: true, contentLength: obj.size, contentType: obj.contentType };
  }

  async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
    const obj = this.objects.get(key);
    if (!obj) throw new Error('Not found');
    return obj.body.subarray(start, end + 1);
  }

  async getObjectStream(key: string): Promise<Response> {
    const obj = this.objects.get(key);
    if (!obj) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(obj.body), { status: 200 });
  }

  async deleteObject(key: string): Promise<boolean> {
    this.deletedKeys.push(key);
    return this.objects.delete(key);
  }
}

function setupTempDb(): { dbPath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-checkin-test-'));
  const dbPath = path.join(dir, 'str-unified-test-checkin.sqlite');
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  getDb();
  seedDatabase({ forceDemoData: false });
  return {
    dbPath,
    cleanup: () => {
      closeDbForTests();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function insertTestReservation(
  overrides: Partial<{
    beds24Ref: string;
    reservationNo: string;
    status: string;
    checkin: string;
    checkout: string;
    adults: number;
    children: number;
    infants: number;
  }> = {}
): { reservationId: number; property: PropertyRecord } {
  const db = getDb();
  db.prepare(`UPDATE properties SET specs_json = '{"permitNo":"上富生第53-35号指令"}' WHERE code = 'TOKINOMA'`).run();
  const prop = db.prepare(`SELECT * FROM properties WHERE code = 'TOKINOMA'`).get() as unknown as PropertyRecord;
  const info = db
    .prepare(
      `INSERT INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota,
         checkin, checkout, nights, guest_first, guest_last, guest_lang,
         adults, children, infants
       ) VALUES (?, ?, ?, ?, 'BKG', ?, ?, 3, 'Alice', 'Tan', 'en', ?, ?, ?)`
    )
    .run(
      overrides.beds24Ref ?? `b24-${crypto.randomUUID().slice(0, 8)}`,
      overrides.reservationNo ?? `RES-${crypto.randomUUID().slice(0, 8)}`,
      prop.id,
      overrides.status ?? 'confirmed',
      overrides.checkin ?? '2026-12-30',
      overrides.checkout ?? '2027-01-02',
      overrides.adults ?? 2,
      overrides.children ?? 1,
      overrides.infants ?? 1
    );
  return { reservationId: Number(info.lastInsertRowid), property: prop };
}

describe('Guest Pre-Arrival Check-In Phase 1 (Security, R2, DB & Lifecycle)', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env.CHECKIN_PII_KEY = TEST_PII_KEY_HEX;
    process.env.CHECKIN_TOKEN_SECRET = TEST_TOKEN_SECRET;
    process.env.CHECKIN_BASE_URL = 'https://checkin.hokkaidoseasons.com';
    delete process.env.STR_ALLOW_HTTP_COOKIE;
    resetCheckinRateLimitsForTest();
  });

  afterEach(() => {
    process.env = { ...origEnv };
    closeDbForTests();
  });

  it('Fix #5: fails closed (CheckinNotConfiguredError 503) when keys are missing or too short', () => {
    delete process.env.CHECKIN_PII_KEY;
    assert.throws(() => getCheckinPiiKey(), (err: unknown) => err instanceof CheckinNotConfiguredError && err.statusCode === 503);

    process.env.CHECKIN_PII_KEY = 'short';
    assert.throws(() => getCheckinPiiKey(), (err: unknown) => err instanceof CheckinNotConfiguredError && err.statusCode === 503);

    process.env.CHECKIN_PII_KEY = TEST_PII_KEY_HEX;
    process.env.CHECKIN_TOKEN_SECRET = 'too-short-secret';
    assert.throws(() => getCheckinTokenSecret(), (err: unknown) => err instanceof CheckinNotConfiguredError && err.statusCode === 503);
  });

  it('encrypts & decrypts PII with AES-256-GCM and rejects tampered ciphertext', () => {
    const ct = encryptPii('山田 太郎 / AB1234567');
    assert.ok(ct.startsWith('v1:'));
    assert.notEqual(ct.includes('山田'), true);
    assert.equal(decryptPii(ct), '山田 太郎 / AB1234567');

    // Flip a character in the ciphertext
    const parts = ct.split(':');
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BB' : 'AA');
    assert.throws(() => decryptPii(parts.join(':')));
  });

  it('Fix #2: R2 presignPut signs exact content-length (1 KB–8 MB), region=auto, UNSIGNED-PAYLOAD', () => {
    const r2 = createR2Client({
      accountId: '12d7daf4d335851b5a43183abbef3c8b',
      bucket: 'str-passports-private',
      accessKeyId: 'AKIA_TEST_KEY',
      secretAccessKey: 'TEST_SECRET_KEY_1234567890',
    });

    const presigned = r2.presignPut({
      key: 'passports/2026-12/42/abc.jpg',
      contentType: 'image/jpeg',
      contentLength: 524288,
      now: new Date('2026-12-29T00:00:00Z'),
    });

    const url = new URL(presigned.url);
    assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
    assert.ok(url.searchParams.get('X-Amz-Credential')?.includes('/20261229/auto/s3/aws4_request'));
    assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host');
    assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
    assert.ok(url.searchParams.get('X-Amz-Signature')?.match(/^[0-9a-f]{64}$/));
    assert.equal(presigned.headers['Content-Length'], '524288');
    assert.equal(presigned.headers['Content-Type'], 'image/jpeg');

    // Rejects < 1 KB and > 8 MB
    assert.throws(() =>
      r2.presignPut({ key: 'a.jpg', contentType: 'image/jpeg', contentLength: 512 })
    );
    assert.throws(() =>
      r2.presignPut({ key: 'a.jpg', contentType: 'image/jpeg', contentLength: 9 * 1024 * 1024 })
    );
  });

  it('Fix #3: enforces strict Origin + application/json CSRF and uses __Host-checkin_session', () => {
    const badOriginReq = new Request('https://checkin.hokkaidoseasons.com/api/public/checkin/exchange', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    });
    assert.throws(() => assertPublicCheckinCsrf(badOriginReq), (err: unknown) => err instanceof CheckinCsrfError && err.statusCode === 403);

    const badContentTypeReq = new Request('https://checkin.hokkaidoseasons.com/api/public/checkin/exchange', {
      method: 'POST',
      headers: { Origin: 'https://checkin.hokkaidoseasons.com', 'Content-Type': 'text/plain' },
    });
    assert.throws(() => assertPublicCheckinCsrf(badContentTypeReq), (err: unknown) => err instanceof CheckinCsrfError && err.statusCode === 403);

    const okReq = new Request('https://checkin.hokkaidoseasons.com/api/public/checkin/exchange', {
      method: 'POST',
      headers: { Origin: 'https://checkin.hokkaidoseasons.com', 'Content-Type': 'application/json' },
    });
    assert.doesNotThrow(() => assertPublicCheckinCsrf(okReq));

    const opts = buildCheckinSessionCookieOptions();
    assert.equal(opts.name, '__Host-checkin_session');
    assert.equal(opts.httpOnly, true);
    assert.equal(opts.secure, true);
    assert.equal(opts.sameSite, 'lax');
    assert.equal(opts.path, '/');

    const signed = signCheckinSessionCookie(77, 2, 1_700_000_000);
    const verified = verifyCheckinSessionCookie(signed, 1_700_000_100);
    assert.deepEqual(verified, { rid: 77, ver: 2, exp: 1_700_003_600 });
    assert.equal(verifyCheckinSessionCookie(signed, 1_700_004_000), null);
    assert.equal(verifyCheckinSessionCookie(signed + 'x', 1_700_000_100), null);
  });

  it('Fix #4: middleware normalizes Host, blocks next-action, rewrites / -> /c, and isolates hosts', () => {
    assert.equal(normalizeRequestHost('CHECKIN.HokkaidoSeasons.com:443'), 'checkin.hokkaidoseasons.com');

    // Spoofed X-Forwarded-Host must NOT bypass Host check
    const spoofed = new NextRequest('https://checkin.hokkaidoseasons.com/api/reservations', {
      headers: { host: 'checkin.hokkaidoseasons.com:443', 'x-forwarded-host': 'ops.hokkaidoseasons.com' },
    });
    assert.equal(middleware(spoofed).status, 404);

    // /manifest.json blocked on checkin host
    const manifestReq = new NextRequest('https://checkin.hokkaidoseasons.com/manifest.json', {
      headers: { host: 'checkin.hokkaidoseasons.com' },
    });
    assert.equal(middleware(manifestReq).status, 404);

    // next-action blocked with 403
    const actionReq = new NextRequest('https://checkin.hokkaidoseasons.com/c', {
      method: 'POST',
      headers: { host: 'checkin.hokkaidoseasons.com', 'next-action': 'abc123' },
    });
    assert.equal(middleware(actionReq).status, 403);

    // Root / on checkin host redirects to /c preserving query string (?lang=)
    const rootReq = new NextRequest('https://checkin.hokkaidoseasons.com/?lang=ja', {
      headers: { host: 'checkin.hokkaidoseasons.com' },
    });
    const rootRes = middleware(rootReq);
    assert.equal(rootRes.status, 307);
    assert.equal(rootRes.headers.get('location'), 'https://checkin.hokkaidoseasons.com/c?lang=ja');
    assert.equal(rootRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(rootRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(rootRes.headers.get('cache-control'), 'no-store');

    // Ops host cannot access /c or /api/public/checkin/*
    const opsCheckinReq = new NextRequest('https://ops.hokkaidoseasons.com/c/abc', {
      headers: { host: 'ops.hokkaidoseasons.com' },
    });
    assert.equal(middleware(opsCheckinReq).status, 404);
  });

  it('Fix #1 + Full Flow: token_hash O(1) lookup, rotation, infants, residency/nationality decoupling, IDOR, magic bytes, quota, resubmit R2 cleanup & ON DELETE SET NULL', async () => {
    const tmp = setupTempDb();
    try {
      const db = getDb();
      const mockR2 = new MockR2Client();
      const sentEmails: Array<{ subject: string; text: string }> = [];
      const { reservationId: resA, property } = insertTestReservation({ adults: 2, children: 1, infants: 1 });
      const { reservationId: resB } = insertTestReservation({ adults: 1, children: 0, infants: 0 });

      // 1. Deterministic HMAC token & UNIQUE token_hash
      const t1 = ensureCheckinTokenForReservation(db, resA);
      const t1Again = ensureCheckinTokenForReservation(db, resA);
      assert.ok(t1 && t1Again);
      assert.equal(t1.rawToken, t1Again.rawToken);
      assert.equal(t1.shortCode, t1Again.shortCode);
      assert.equal(t1.rawToken, deriveCheckinToken(resA, 1));

      const dbTokenRow = db.prepare(`SELECT token_hash FROM checkin_tokens WHERE reservation_id = ?`).get(resA) as { token_hash: string };
      assert.equal(dbTokenRow.token_hash, hashCheckinToken(t1.rawToken));

      // O(1) exchange by token
      assert.deepEqual(exchangeCheckinToken(db, t1.rawToken, Date.parse('2026-12-29T00:00:00Z')), {
        reservationId: resA,
        tokenVersion: 1,
      });

      // Zero-PII session includes infants (2 + 1 + 1 = 4)
      const sess = getPublicCheckinSession(db, resA, 1, Date.parse('2026-12-29T00:00:00Z'));
      assert.equal(sess.expectedGuests, 4);
      assert.equal(sess.status, 'pending');
      assert.equal('guest_first' in sess, false);

      // 2. Template variable {{checkin_url}} only renders for confirmed bookings (legacy checkin_code removed)
      const confirmedVars = buildReservationTemplateVars(
        property,
        {
          id: resA,
          status: 'confirmed',
          guest_first: 'Alice',
          guest_last: 'Tan',
          checkin: '2026-12-30',
          checkout: '2027-01-02',
          nights: 3,
          reservation_no: 'RES-A',
          ota: 'BKG',
          adults: 2,
          children: 1,
        },
        'en',
        { db }
      );
      assert.equal(confirmedVars.checkin_url, `${t1.checkinUrl}?lang=en`);
      assert.equal('checkin_code' in confirmedVars, false);

      const cancelledVars = buildReservationTemplateVars(
        property,
        {
          id: resA,
          status: 'cancelled',
          guest_first: 'Alice',
          guest_last: 'Tan',
          checkin: '2026-12-30',
          checkout: '2027-01-02',
          nights: 3,
          reservation_no: 'RES-A',
          ota: 'BKG',
          adults: 2,
          children: 1,
        },
        'en',
        { db }
      );
      assert.equal(cancelledVars.checkin_url, '');
      assert.equal('checkin_code' in cancelledVars, false);

      // Quick FAQ rendering also resolves {{checkin_url}} for confirmed reservations
      db.prepare(
        `INSERT INTO faq_templates (property_id, faq_key, title, language, body, needs_review, updated_by, updated_at)
         VALUES (NULL, 'test_checkin_faq', 'Online Check-in', 'en', 'Complete check-in: {{checkin_url}}', 0, 'test', datetime('now'))`
      ).run();
      const faqRendered = renderFaqForReservation(
        db,
        { id: 1, email: 'owner@str.local', name: 'Owner', role: 'owner', uiLang: 'en', allowedPropertyIds: [], canPostPrices: true },
        resA,
        'test_checkin_faq',
        'en'
      );
      assert.ok(faqRendered);
      assert.equal(faqRendered.unresolved.length, 0);
      assert.equal(faqRendered.rendered, `Complete check-in: ${t1.checkinUrl}?lang=en`);

      // 3. Presigned upload + magic-byte rejection + cross-res IDOR (403)
      const badUpload = createPresignedPassportUpload(
        db,
        resA,
        1,
        { contentType: 'image/jpeg', sizeBytes: 4096 },
        { r2Client: mockR2, nowMs: Date.parse('2026-12-29T00:00:00Z') }
      );
      const badTempRow = db.prepare(`SELECT r2_key FROM checkin_temp_uploads WHERE id = ?`).get(badUpload.uploadId) as { r2_key: string };
      mockR2.putMockObject(badTempRow.r2_key, INVALID_HTML_HEADER, 'image/jpeg', 4096);

      await assert.rejects(
        () =>
          submitGuestCheckin(
            db,
            resA,
            1,
            {
              consentAccepted: true,
              guests: [
                {
                  residency: 'non_resident',
                  nationality: 'Singapore',
                  fullName: 'Alice Tan',
                  address: '12 Orchard Rd, Singapore',
                  contact: '+65 9123 4567',
                  passportNo: 'E1234567A',
                  passportUploadId: badUpload.uploadId,
                },
              ],
            },
            { r2Client: mockR2, nowMs: Date.parse('2026-12-29T00:00:00Z') }
          ),
        (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 400 && err.code === 'INVALID_FILE_SIGNATURE'
      );
      assert.ok(mockR2.deletedKeys.includes(badTempRow.r2_key), 'Invalid file must be deleted from R2 immediately');

      // Upload for Res A, try submitting on Res B -> 403 IDOR
      const tB = ensureCheckinTokenForReservation(db, resB)!;
      const uploadA = createPresignedPassportUpload(
        db,
        resA,
        1,
        { contentType: 'image/jpeg', sizeBytes: 4096 },
        { r2Client: mockR2, nowMs: Date.parse('2026-12-29T00:00:00Z') }
      );
      const uploadARow = db.prepare(`SELECT r2_key FROM checkin_temp_uploads WHERE id = ?`).get(uploadA.uploadId) as { r2_key: string };
      mockR2.putMockObject(uploadARow.r2_key, VALID_JPEG_HEADER, 'image/jpeg', 4096);

      await assert.rejects(
        () =>
          submitGuestCheckin(
            db,
            resB,
            tB.tokenVersion,
            {
              consentAccepted: true,
              guests: [
                {
                  residency: 'non_resident',
                  nationality: 'Singapore',
                  fullName: 'Evil Guest',
                  address: '99 Bad St, Nowhere',
                  contact: 'evil@example.com',
                  passportNo: 'E9999999X',
                  passportUploadId: uploadA.uploadId,
                },
              ],
            },
            { r2Client: mockR2, nowMs: Date.parse('2026-12-29T00:00:00Z') }
          ),
        (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 403 && err.code === 'UPLOAD_FORBIDDEN'
      );

      // 4a. Crafted non_resident + nationality='Japan' without passport MUST be rejected (Fix #2)
      await assert.rejects(
        () =>
          submitGuestCheckin(
            db,
            resA,
            1,
            {
              consentAccepted: true,
              guests: [
                {
                  residency: 'non_resident',
                  nationality: 'Japan',
                  fullName: 'Bypass Attempt',
                  address: '42 Collins St, Melbourne, Australia',
                  contact: 'bypass@example.com',
                },
              ],
            },
            { r2Client: mockR2, nowMs: Date.parse('2026-12-29T00:55:00Z') }
          ),
        (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 400 && err.code === 'MISSING_PASSPORT_UPLOAD'
      );

      // 4b. Valid mixed submission: Foreign resident in Japan + Japanese citizen + Overseas visitor
      const sub1 = await submitGuestCheckin(
        db,
        resA,
        1,
        {
          locale: 'en',
          consentAccepted: true,
          idempotencyKey: 'idem-1',
          guests: [
            {
              residency: 'jp_resident',
              nationality: 'Australia',
              fullName: "Liam O'Connor",
              address: '1-2-3 Chuo-ku, Sapporo, Hokkaido',
              contact: '+81 90-1234-5678',
            },
            {
              residency: 'jp_resident',
              nationality: 'Japan',
              fullName: 'Hanako Sato',
              address: '42 Collins St, Melbourne, Australia',
              contact: 'hanako@example.com',
            },
            {
              residency: 'non_resident',
              nationality: 'Singapore',
              fullName: 'Alice Tan',
              address: '12 Orchard Rd, Singapore',
              contact: '+65 9123 4567',
              passportNo: 'e1234-567a',
              passportUploadId: uploadA.uploadId,
            },
          ],
        },
        {
          r2Client: mockR2,
          sendEmail: async (p) => {
            sentEmails.push({ subject: p.subject, text: p.text });
            return { messageId: 'msg-1' };
          },
          nowMs: Date.parse('2026-12-29T01:00:00Z'),
        }
      );

      assert.equal(sub1.version, 1);
      assert.equal(sub1.alreadySubmitted, false);
      assert.equal(sentEmails.length, 1);
      assert.equal(sentEmails[0].text.includes('E1234567A'), false, 'Host email must contain zero PII');

      // Check decrypted guest fields & nationality preservation
      const savedGuests = db
        .prepare(`SELECT guest_index, residency, nationality, full_name_enc, passport_no_enc, passport_r2_key FROM checkin_guests WHERE submission_id = ? ORDER BY guest_index ASC`)
        .all(sub1.submissionId) as Array<{
        guest_index: number;
        residency: string;
        nationality: string;
        full_name_enc: string;
        passport_no_enc: string | null;
        passport_r2_key: string | null;
      }>;
      assert.equal(savedGuests.length, 3);
      assert.equal(savedGuests[0].residency, 'jp_resident');
      assert.equal(savedGuests[0].nationality, 'Australia');
      assert.equal(decryptPii(savedGuests[0].full_name_enc), "Liam O'Connor");
      assert.equal(savedGuests[0].passport_no_enc, null);
      assert.equal(savedGuests[1].nationality, 'Japan');
      assert.equal(savedGuests[1].passport_no_enc, null);
      assert.equal(decryptPii(savedGuests[2].passport_no_enc!), 'E1234567A');
      assert.equal(savedGuests[2].passport_r2_key, uploadARow.r2_key);

      // Post-submit session returns submitted guests' full names only (no address/contact/passport) and auto-locks immediately
      const sessAfter = getPublicCheckinSession(db, resA, 1, Date.parse('2026-12-29T02:00:00Z'));
      assert.equal(sessAfter.status, 'submitted');
      assert.equal(sessAfter.canResubmit, false);
      assert.deepEqual(
        sessAfter.guestSummary.map((g) => ({ guestIndex: g.guestIndex, fullName: g.fullName, residency: g.residency })),
        [
          { guestIndex: 1, fullName: "Liam O'Connor", residency: 'jp_resident' },
          { guestIndex: 2, fullName: 'Hanako Sato', residency: 'jp_resident' },
          { guestIndex: 3, fullName: 'Alice Tan', residency: 'non_resident' },
        ]
      );
      for (const g of sessAfter.guestSummary) {
        assert.equal('address' in g, false);
        assert.equal('contact' in g, false);
        assert.equal('passportNo' in g, false);
        assert.equal('passportUploadId' in g, false);
        assert.equal('initials' in g, false);
      }

      // 5. Auto-lock on first submit: guest cannot upload or resubmit to overwrite existing data
      assert.throws(
        () =>
          createPresignedPassportUpload(
            db,
            resA,
            1,
            { contentType: 'application/pdf', sizeBytes: 8192 },
            { r2Client: mockR2, nowMs: Date.parse('2026-12-29T02:00:00Z') }
          ),
        (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 409 && err.code === 'ALREADY_SUBMITTED'
      );

      await assert.rejects(
        () =>
          submitGuestCheckin(
            db,
            resA,
            1,
            {
              consentAccepted: true,
              guests: [
                {
                  residency: 'jp_resident',
                  nationality: '',
                  fullName: 'Overwrite Attempt',
                  address: '123 Fake St, Tokyo',
                  contact: '+81 90-0000-0000',
                },
              ],
            },
            { r2Client: mockR2, nowMs: Date.parse('2026-12-29T02:05:00Z') }
          ),
        (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 409 && err.code === 'ALREADY_SUBMITTED'
      );

      // 6. Token rotation revokes old link immediately
      const rotated = rotateCheckinTokenForReservation(db, resA, 'owner@str.local')!;
      assert.equal(rotated.tokenVersion, 2);
      assert.throws(() => exchangeCheckinToken(db, t1.rawToken, Date.parse('2026-12-29T03:00:00Z')));
      assert.deepEqual(exchangeCheckinToken(db, rotated.rawToken, Date.parse('2026-12-29T03:00:00Z')), {
        reservationId: resA,
        tokenVersion: 2,
      });

      // 7. Statutory immutability: deleting reservation sets reservation_id = NULL without deleting submission
      db.prepare(`DELETE FROM reservations WHERE id = ?`).run(resA);
      const survivingSub = db
        .prepare(`SELECT reservation_id, property_code, permit_no, reservation_no FROM checkin_submissions WHERE id = ?`)
        .get(sub1.submissionId) as {
        reservation_id: number | null;
        property_code: string;
        permit_no: string;
        reservation_no: string;
      };
      assert.equal(survivingSub.reservation_id, null);
      assert.equal(survivingSub.property_code, 'TOKINOMA');
      assert.ok(survivingSub.permit_no.length > 0);
    } finally {
      tmp.cleanup();
    }
  });

  it('enforces 24h per-reservation upload quota (max 30 files / 60 MB -> 429)', () => {
    const tmp = setupTempDb();
    try {
      const db = getDb();
      const mockR2 = new MockR2Client();
      const { reservationId } = insertTestReservation();
      ensureCheckinTokenForReservation(db, reservationId);
      const nowMs = Date.parse('2026-12-29T00:00:00Z');

      // 7 uploads of 8 MB = 56 MB (allowed); 8th upload of 8 MB (64 MB > 60 MB) -> 429
      for (let i = 0; i < 7; i++) {
        createPresignedPassportUpload(
          db,
          reservationId,
          1,
          { contentType: 'image/jpeg', sizeBytes: 8 * 1024 * 1024 },
          { r2Client: mockR2, nowMs }
        );
      }
      assert.throws(
        () =>
          createPresignedPassportUpload(
            db,
            reservationId,
            1,
            { contentType: 'image/jpeg', sizeBytes: 8 * 1024 * 1024 },
            { r2Client: mockR2, nowMs }
          ),
        (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 429 && err.code === 'UPLOAD_QUOTA_EXCEEDED'
      );
    } finally {
      tmp.cleanup();
    }
  });

  it('Fix #6: exact leap-year 3yr+30d retention, cancelled_detected_at 14d purge across ALL versions, and 2h orphan sweep', async () => {
    // Leap year calendar math checks
    assert.equal(computeRetainUntilIso('2025-02-28'), '2028-03-29'); // 2028 is leap year
    assert.equal(computeRetainUntilIso('2028-02-29'), '2031-03-30'); // clamped Feb 28 + 30d = Mar 30
    assert.equal(detectMagicBytesMime(VALID_JPEG_HEADER), 'image/jpeg');
    assert.equal(detectMagicBytesMime(VALID_PDF_HEADER), 'application/pdf');
    assert.equal(detectMagicBytesMime(INVALID_HTML_HEADER), null);

    const tmp = setupTempDb();
    try {
      const db = getDb();
      const mockR2 = new MockR2Client();
      const { reservationId } = insertTestReservation({ checkin: '2026-12-30', checkout: '2027-01-02' });
      ensureCheckinTokenForReservation(db, reservationId);

      // Submit a guest with passport
      const up = createPresignedPassportUpload(
        db,
        reservationId,
        1,
        { contentType: 'image/jpeg', sizeBytes: 4096 },
        { r2Client: mockR2, nowMs: Date.parse('2026-12-01T00:00:00Z') }
      );
      const upRow = db.prepare(`SELECT r2_key FROM checkin_temp_uploads WHERE id = ?`).get(up.uploadId) as { r2_key: string };
      mockR2.putMockObject(upRow.r2_key, VALID_JPEG_HEADER, 'image/jpeg', 4096);

      const sub = await submitGuestCheckin(
        db,
        reservationId,
        1,
        {
          consentAccepted: true,
          guests: [
            {
              residency: 'non_resident',
              nationality: 'Australia',
              fullName: 'Test Guest',
              address: '10 George St, Sydney',
              contact: 'test@example.com',
              passportNo: 'PA1234567',
              passportUploadId: up.uploadId,
            },
          ],
        },
        { r2Client: mockR2, nowMs: Date.parse('2026-12-01T00:05:00Z') }
      );

      // Also insert a legacy unpurged non-latest version (is_latest = 0) with its own R2 object to verify ALL versions purge
      const nonLatestKey = 'passports/2026-12/legacy-v0.jpg';
      mockR2.putMockObject(nonLatestKey, VALID_JPEG_HEADER, 'image/jpeg', 2048);
      const legacySubId = Number(
        db
          .prepare(
            `INSERT INTO checkin_submissions (
               reservation_id, property_id, property_code, property_name, permit_no,
               reservation_no, checkin_date, checkout_date, version, is_latest, status,
               consent_accepted_at, retain_until
             ) VALUES (?, 1, 'TOKINOMA', 'Tokinoma', 'P1', 'RES-X', '2026-12-30', '2027-01-02', 0, 0, 'submitted', '2026-12-01T00:00:00Z', '2030-02-01')`
          )
          .run(reservationId).lastInsertRowid
      );
      db.prepare(
        `INSERT INTO checkin_guests (submission_id, guest_index, residency, nationality, full_name_enc, address_enc, contact_enc, passport_r2_key)
         VALUES (?, 1, 'non_resident', 'Australia', 'v1:enc', 'v1:enc', 'v1:enc', ?)`
      ).run(legacySubId, nonLatestKey);

      // Also insert an uncommitted orphan temp upload from 3 hours ago
      const orphanKey = 'passports/2026-12/orphan.jpg';
      mockR2.putMockObject(orphanKey, VALID_JPEG_HEADER, 'image/jpeg', 2048);
      db.prepare(
        `INSERT INTO checkin_temp_uploads (id, reservation_id, r2_key, mime_type, size_bytes, created_at)
         VALUES ('orphan-1', ?, ?, 'image/jpeg', 2048, '2026-12-28 20:00:00')`
      ).run(reservationId, orphanKey);

      // Cancel booking on Dec 29 (28 days after submit!) -> must stamp cancelled_detected_at, NOT purge yet
      db.prepare(`UPDATE reservations SET status = 'cancelled' WHERE id = ?`).run(reservationId);
      const run1 = await runCheckinRetentionAndCleanup(db, {
        r2Client: mockR2,
        nowMs: Date.parse('2026-12-29T00:00:00Z'),
      });
      assert.equal(run1.cancelledStamped, 2);
      assert.equal(run1.cancelledPurged, 0, 'Must NOT purge immediately even though submitted >14d ago');
      assert.equal(run1.orphansCleaned, 1);
      assert.ok(mockR2.deletedKeys.includes(orphanKey));

      // 14 days after cancelled_detected_at -> BOTH is_latest=1 and is_latest=0 purge + R2 deleted
      const run2 = await runCheckinRetentionAndCleanup(db, {
        r2Client: mockR2,
        nowMs: Date.parse('2027-01-12T00:01:00Z'),
      });
      assert.equal(run2.cancelledPurged, 2);
      assert.ok(mockR2.deletedKeys.includes(upRow.r2_key));
      assert.ok(mockR2.deletedKeys.includes(nonLatestKey));

      const purgedLatest = db.prepare(`SELECT purged_at FROM checkin_submissions WHERE id = ?`).get(sub.submissionId) as { purged_at: string | null };
      assert.ok(purgedLatest.purged_at);
    } finally {
      tmp.cleanup();
    }
  });
});
