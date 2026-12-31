import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import {
  CheckinHttpError,
  createPresignedPassportUpload,
  ensureCheckinTokenForReservation,
  exportStatutoryRegisterCsv,
  getHostCheckinSummary,
  getHostPassportFileMeta,
  reopenCheckinSubmission,
  submitGuestCheckin,
  verifyCheckinSubmission,
} from '../src/lib/services/checkin';
import type { CheckinR2Client, HeadObjectResult, PresignPutInput, PresignPutResult } from '../src/lib/services/r2-client';

const TEST_PII_KEY_HEX = crypto.randomBytes(32).toString('hex');
const TEST_TOKEN_SECRET = 'test-checkin-phase3-secret-at-least-32-bytes-long-999';
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);

class MockR2 implements CheckinR2Client {
  objects = new Map<string, { body: Buffer; contentType: string; size: number }>();
  presignPut(input: PresignPutInput): PresignPutResult {
    return {
      url: `https://mock-r2.local/bucket/${input.key}`,
      headers: { 'Content-Type': input.contentType, 'Content-Length': String(input.contentLength) },
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };
  }
  async headObject(key: string): Promise<HeadObjectResult> {
    const o = this.objects.get(key);
    return o ? { exists: true, contentLength: o.size, contentType: o.contentType } : { exists: false, contentLength: null, contentType: null };
  }
  async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
    return this.objects.get(key)!.body.subarray(start, end + 1);
  }
  async getObjectStream(key: string): Promise<Response> {
    const o = this.objects.get(key);
    return o ? new Response(new Uint8Array(o.body), { status: 200 }) : new Response(null, { status: 404 });
  }
  async deleteObject(key: string): Promise<boolean> {
    return this.objects.delete(key);
  }
}

describe('Guest Pre-Arrival Check-In Phase 3 (Host Ops, Verify/Reopen, Passport IDOR & Statutory CSV)', () => {
  const origEnv = { ...process.env };
  let tmpDir = '';

  beforeEach(() => {
    process.env.CHECKIN_PII_KEY = TEST_PII_KEY_HEX;
    process.env.CHECKIN_TOKEN_SECRET = TEST_TOKEN_SECRET;
    process.env.CHECKIN_BASE_URL = 'https://checkin.hokkaidoseasons.com';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-checkin-p3-'));
    process.env.STR_DB_PATH = path.join(tmpDir, 'str-unified-test-p3.sqlite');
    closeDbForTests();
    getDb();
    seedDatabase({ forceDemoData: false });
  });

  afterEach(() => {
    process.env = { ...origEnv };
    closeDbForTests();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports host summary, verify/reopen locking, passport IDOR blocking, and formula-safe scoped CSV export', async () => {
    const db = getDb();
    const r2 = new MockR2();
    db.prepare(`UPDATE properties SET specs_json = '{"permitNo":"上富生第53-35号指令"}' WHERE code = 'TOKINOMA'`).run();
    const tokinoma = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
    const pier6 = db.prepare(`SELECT id FROM properties WHERE code = 'PIER6-101'`).get() as { id: number };

    const resA = Number(
      db
        .prepare(
          `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, guest_lang, adults, children, infants)
           VALUES ('b24-p3-a', 'RES-P3-A', ?, 'confirmed', 'BKG', '2026-12-30', '2027-01-02', 3, 'Alice', 'Tan', 'en', 2, 0, 0)`
        )
        .run(tokinoma.id).lastInsertRowid
    );
    const resB = Number(
      db
        .prepare(
          `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, guest_lang, adults, children, infants)
           VALUES ('b24-p3-b', 'RES-P3-B', ?, 'confirmed', 'ABB', '2026-12-30', '2027-01-02', 3, 'Ken', 'Sato', 'ja', 1, 0, 0)`
        )
        .run(pier6.id).lastInsertRowid
    );

    const tokA = ensureCheckinTokenForReservation(db, resA)!;
    const up = createPresignedPassportUpload(
      db,
      resA,
      tokA.tokenVersion,
      { contentType: 'image/jpeg', sizeBytes: 4096 },
      { r2Client: r2, nowMs: Date.parse('2026-12-29T00:00:00Z') }
    );
    const tempRow = db.prepare(`SELECT r2_key FROM checkin_temp_uploads WHERE id = ?`).get(up.uploadId) as { r2_key: string };
    r2.objects.set(tempRow.r2_key, { body: VALID_JPEG, contentType: 'image/jpeg', size: 4096 });

    await submitGuestCheckin(
      db,
      resA,
      tokA.tokenVersion,
      {
        consentAccepted: true,
        guests: [
          {
            residency: 'non_resident',
            nationality: 'Singapore',
            fullName: '=SUM(1+1) Alice Tan', // CSV formula injection payload
            address: '12 Orchard Rd, Singapore',
            contact: '+65 9123 4567',
            passportNo: 'E1234567A',
            passportUploadId: up.uploadId,
          },
        ],
      },
      { r2Client: r2, nowMs: Date.parse('2026-12-29T01:00:00Z') }
    );

    // 1. Host summary decrypts PII cleanly
    const sum = getHostCheckinSummary(db, resA, 'owner@str.local')!;
    assert.equal(sum.configured, true);
    assert.equal(sum.status, 'submitted');
    assert.equal(sum.checkinUrl, `${tokA.checkinUrl}?lang=en`);
    assert.equal(sum.submission?.guests[0].passportNo, 'E1234567A');
    assert.equal(sum.submission?.guests[0].hasPassportFile, true);

    const guestId = sum.submission!.guests[0].id;

    // 2. Passport metadata authorized for resA, blocked (null) for resB (cross-reservation IDOR)
    const metaOk = getHostPassportFileMeta(db, resA, guestId);
    assert.ok(metaOk);
    assert.equal(metaOk.mime, 'image/jpeg');
    assert.equal(getHostPassportFileMeta(db, resB, guestId), null);

    // 3. Verify locks guest resubmission (409); Reopen unlocks it
    verifyCheckinSubmission(db, resA, 'owner@str.local', Date.parse('2026-12-29T02:00:00Z'));
    assert.equal(getHostCheckinSummary(db, resA)!.status, 'verified');

    await assert.rejects(
      () =>
        submitGuestCheckin(
          db,
          resA,
          tokA.tokenVersion,
          {
            consentAccepted: true,
            guests: [
              {
                residency: 'jp_resident',
                nationality: 'Japan',
                fullName: 'Taro Yamada',
                address: '1-2-3 Sapporo',
                contact: '090-1234-5678',
              },
            ],
          },
          { r2Client: r2, nowMs: Date.parse('2026-12-29T03:00:00Z') }
        ),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 409
    );

    reopenCheckinSubmission(db, resA, 'owner@str.local');
    assert.equal(getHostCheckinSummary(db, resA)!.status, 'reopened');

    // 4. Statutory CSV export: UTF-8 BOM, formula neutralized, and scoped by allowedPropertyIds
    const csvOwner = exportStatutoryRegisterCsv(db, {});
    assert.ok(csvOwner.startsWith('\uFEFFProperty,Permit No,'));
    assert.ok(csvOwner.includes('上富生第53-35号指令'));
    assert.ok(csvOwner.includes("'=SUM(1+1) Alice Tan"), 'Formula injection must be neutralized with leading quote');
    assert.ok(csvOwner.includes('E1234567A'));

    const csvScopedOther = exportStatutoryRegisterCsv(db, { allowedPropertyIds: [pier6.id] });
    assert.equal(csvScopedOther.includes('RES-P3-A'), false, 'Scoped property user must not see other properties');

    // 5. Graceful degradation when keys are not configured yet
    delete process.env.CHECKIN_PII_KEY;
    const unconfiguredSum = getHostCheckinSummary(db, resA)!;
    assert.equal(unconfiguredSum.configured, false);
    assert.equal(unconfiguredSum.submission?.guests[0].fullName, '[LOCKED]');
  });

  it('Audit Hardening Fixes #2–#6: empty allowedPropertyIds CSV, re-confirmed booking safety, R2_BUCKET fallback, verified upload lock, orphan quota preservation & /_next/image block', async () => {
    const { readR2ConfigFromEnv } = await import('../src/lib/services/r2-client');
    const { runCheckinRetentionAndCleanup } = await import('../src/lib/services/checkin');
    const { middleware, config } = await import('../src/middleware');
    const { NextRequest } = await import('next/server');

    // Fix #4: R2_BUCKET fallback when R2_BUCKET_NAME is unset
    delete process.env.R2_BUCKET_NAME;
    process.env.R2_BUCKET = 'str-passports-private';
    process.env.R2_ACCOUNT_ID = 'acct123';
    process.env.R2_ACCESS_KEY_ID = 'key123';
    process.env.R2_SECRET_ACCESS_KEY = 'secret123';
    assert.equal(readR2ConfigFromEnv().bucket, 'str-passports-private');

    // Fix #6: middleware matcher covers /_next/image and blocks it on checkin host
    assert.deepEqual(config.matcher, ['/(.*)']);
    const nextImgReq = new NextRequest('https://checkin.hokkaidoseasons.com/_next/image?url=/x.png', {
      headers: { host: 'checkin.hokkaidoseasons.com' },
    });
    assert.equal(middleware(nextImgReq).status, 404);

    const db = getDb();
    const r2 = new MockR2();
    const tokinoma = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
    const resId = Number(
      db
        .prepare(
          `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, guest_lang, adults, children, infants)
           VALUES ('b24-h1', 'RES-HARDEN-1', ?, 'confirmed', 'BKG', '2026-12-30', '2027-01-02', 3, 'Bob', 'Lee', 'en', 1, 0, 0)`
        )
        .run(tokinoma.id).lastInsertRowid
    );

    const tok = ensureCheckinTokenForReservation(db, resId)!;
    const sub = await submitGuestCheckin(
      db,
      resId,
      tok.tokenVersion,
      {
        consentAccepted: true,
        guests: [
          {
            residency: 'jp_resident',
            nationality: 'Japan',
            fullName: 'Bob Lee',
            address: '1-2-3 Sapporo, Hokkaido',
            contact: '090-1234-5678',
          },
        ],
      },
      { r2Client: r2, nowMs: Date.parse('2026-12-20T00:00:00Z') }
    );

    // Fix #2: empty allowedPropertyIds [] returns header-only CSV (zero leaked rows)
    const emptyCsv = exportStatutoryRegisterCsv(db, { allowedPropertyIds: [] });
    assert.equal(emptyCsv.includes('RES-HARDEN-1'), false, 'Empty allowedPropertyIds must never dump all properties');
    assert.ok(emptyCsv.startsWith('\uFEFFProperty,Permit No,'));

    // Fix #3: briefly cancelled then re-confirmed booking clears cancelled_detected_at and is NOT purged
    db.prepare(`UPDATE reservations SET status = 'cancelled' WHERE id = ?`).run(resId);
    await runCheckinRetentionAndCleanup(db, { r2Client: r2, nowMs: Date.parse('2026-12-21T00:00:00Z') });
    const stamped = db.prepare(`SELECT cancelled_detected_at FROM checkin_submissions WHERE id = ?`).get(sub.submissionId) as { cancelled_detected_at: string | null };
    assert.ok(stamped.cancelled_detected_at);

    db.prepare(`UPDATE reservations SET status = 'confirmed' WHERE id = ?`).run(resId);
    const afterReconfirm = await runCheckinRetentionAndCleanup(db, {
      r2Client: r2,
      nowMs: Date.parse('2027-01-10T00:00:00Z'), // > 14 days after original glitch!
    });
    assert.equal(afterReconfirm.cancelledPurged, 0);
    const cleared = db.prepare(`SELECT cancelled_detected_at, purged_at FROM checkin_submissions WHERE id = ?`).get(sub.submissionId) as {
      cancelled_detected_at: string | null;
      purged_at: string | null;
    };
    assert.equal(cleared.cancelled_detected_at, null);
    assert.equal(cleared.purged_at, null);

    // Fix #6: orphan cleanup retries on R2 failure and preserves 24h quota after success
    const failingR2 = new MockR2();
    failingR2.deleteObject = async () => {
      throw new Error('R2 network error');
    };
    db.prepare(
      `INSERT INTO checkin_temp_uploads (id, reservation_id, r2_key, mime_type, size_bytes, created_at)
       VALUES ('orph-fail', ?, 'passports/2026-12/fail.jpg', 'image/jpeg', 4096, '2026-12-28 10:00:00')`
    ).run(resId);
    const failSweep = await runCheckinRetentionAndCleanup(db, {
      r2Client: failingR2,
      nowMs: Date.parse('2026-12-28T15:00:00Z'),
    });
    assert.equal(failSweep.r2Deleted, 0);
    assert.equal(failSweep.orphansCleaned, 0);

    const okSweep = await runCheckinRetentionAndCleanup(db, {
      r2Client: r2,
      nowMs: Date.parse('2026-12-28T15:00:00Z'),
    });
    assert.equal(okSweep.r2Deleted, 1);
    assert.equal(okSweep.orphansCleaned, 1);
    // Row remains as orphan_deleted tombstone inside 24h window so quota cannot be reset
    const tombstone = db.prepare(`SELECT committed_at FROM checkin_temp_uploads WHERE id = 'orph-fail'`).get() as { committed_at: string | null } | undefined;
    assert.equal(tombstone?.committed_at, 'orphan_deleted');

    // Fix #6: verified submission blocks new presigned upload URLs with 409
    // Auto-lock on first submit: uploads and fallback lookup are both blocked immediately (409 ALREADY_SUBMITTED)
    verifyCheckinSubmission(db, resId, 'owner@str.local', Date.parse('2026-12-29T00:00:00Z'));
    assert.throws(
      () =>
        createPresignedPassportUpload(
          db,
          resId,
          tok.tokenVersion,
          { contentType: 'image/jpeg', sizeBytes: 4096 },
          { r2Client: r2, nowMs: Date.parse('2026-12-29T01:00:00Z') }
        ),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 409 && err.code === 'ALREADY_SUBMITTED'
    );

    const { exchangeReservationLookup, updateHostCheckinGuests } = await import('../src/lib/services/checkin');
    assert.throws(
      () => exchangeReservationLookup(db, 'RES-HARDEN-1', '2026-12-30', 'ip-test', Date.parse('2026-12-29T01:00:00Z')),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 409 && err.code === 'ALREADY_SUBMITTED'
    );

    // Host-side Edit & Save updates encrypted guest details in place and blocks cross-reservation guest IDOR
    const beforeEdit = getHostCheckinSummary(db, resId)!;
    const guestId = beforeEdit.submission!.guests[0].id;
    updateHostCheckinGuests(
      db,
      resId,
      [
        {
          id: guestId,
          fullName: 'Updated Guest Name',
          residency: 'jp_resident',
          address: '1-2-3 Odori, Sapporo, Hokkaido',
          contact: '+81 90-9999-8888',
        },
      ],
      'owner@str.local'
    );
    const afterEdit = getHostCheckinSummary(db, resId)!;
    assert.equal(afterEdit.submission!.guests[0].fullName, 'Updated Guest Name');
    assert.equal(afterEdit.submission!.guests[0].address, '1-2-3 Odori, Sapporo, Hokkaido');
    assert.equal(afterEdit.submission!.guests[0].contact, '+81 90-9999-8888');
    assert.throws(
      () =>
        updateHostCheckinGuests(
          db,
          resId,
          [
            {
              id: 999999,
              fullName: 'Cross Res Hack',
              residency: 'jp_resident',
              address: 'Tokyo',
              contact: '090-0000-0000',
            },
          ],
          'owner@str.local'
        ),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 400 && err.code === 'INVALID_GUEST_ID'
    );

    // Revoked token still returns 404 on fallback lookup
    db.prepare(`UPDATE checkin_tokens SET revoked_at = '2026-12-29T01:05:00Z' WHERE reservation_id = ?`).run(resId);
    assert.throws(
      () => exchangeReservationLookup(db, 'RES-HARDEN-1', '2026-12-30', 'ip-test', Date.parse('2026-12-29T01:10:00Z')),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 404
    );

    // Fix #3 (Review v2): CSV outputs 'See Passport Copy' when nationality & passport_no are blank and passport copy exists
    db.prepare(
      `UPDATE checkin_guests SET nationality = '', passport_no_enc = NULL, passport_r2_key = 'passports/2026-12/test.jpg' WHERE submission_id = ?`
    ).run(sub.submissionId);
    const csvSub = exportStatutoryRegisterCsv(db, {});
    assert.ok(csvSub.includes(',See Passport Copy,'));
  });
});
