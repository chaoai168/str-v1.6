import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import {
  CheckinHttpError,
  createPresignedPassportUpload,
  ensureCheckinTokenForReservation,
  exportStatutoryRegisterCsv,
  getHostCheckinSubmissionById,
  getHostPassportFileMetaBySubmission,
  listHostCheckinRegister,
  submitGuestCheckin,
  updateHostCheckinGuestsById,
  verifyCheckinSubmissionById,
} from '../src/lib/services/checkin';
import { recordPassportViewAndCheckBurst } from '../src/lib/services/checkin-passport-stream';
import {
  getRegisterRecordDetail,
  getRegisterRecordMessages,
  listAllReservationsRegister,
  parseRegisterKey,
} from '../src/lib/services/register';
import type { CheckinR2Client, HeadObjectResult } from '../src/lib/services/r2-client';

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]);

function makeMockR2(): CheckinR2Client {
  const objects = new Map<string, { bytes: Buffer; contentType: string; size: number }>();
  return {
    presignPut({ key, contentType, contentLength, now }) {
      const expiresAt = new Date((now ?? new Date()).getTime() + 300_000).toISOString();
      objects.set(key, { bytes: VALID_JPEG, contentType, size: contentLength });
      return {
        url: `https://r2.test/${key}`,
        headers: { 'Content-Type': contentType, 'Content-Length': String(contentLength) },
        expiresAt,
      };
    },
    async headObject(key): Promise<HeadObjectResult> {
      const obj = objects.get(key);
      return obj
        ? { exists: true, contentLength: obj.size, contentType: obj.contentType }
        : { exists: false, contentLength: null, contentType: null };
    },
    async getObjectRange(key, start, end): Promise<Buffer> {
      const obj = objects.get(key);
      if (!obj) throw new Error('missing');
      return obj.bytes.subarray(start, end + 1);
    },
    async getObjectStream(key): Promise<Response> {
      const obj = objects.get(key);
      return obj ? new Response(new Uint8Array(obj.bytes), { status: 200 }) : new Response(null, { status: 404 });
    },
    async deleteObject(key): Promise<boolean> {
      return objects.delete(key);
    },
  };
}

let tmpDir = '';
let prevDbPath: string | undefined;
let prevTokenSecret: string | undefined;
let prevPiiKey: string | undefined;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-register-test-'));
  prevDbPath = process.env.STR_DB_PATH;
  prevTokenSecret = process.env.CHECKIN_TOKEN_SECRET;
  prevPiiKey = process.env.CHECKIN_PII_KEY;
  process.env.STR_DB_PATH = path.join(tmpDir, 'test.sqlite');
  process.env.CHECKIN_TOKEN_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.CHECKIN_PII_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  closeDbForTests();
  seedDatabase();
});

afterEach(() => {
  closeDbForTests();
  if (prevDbPath === undefined) delete process.env.STR_DB_PATH;
  else process.env.STR_DB_PATH = prevDbPath;
  if (prevTokenSecret === undefined) delete process.env.CHECKIN_TOKEN_SECRET;
  else process.env.CHECKIN_TOKEN_SECRET = prevTokenSecret;
  if (prevPiiKey === undefined) delete process.env.CHECKIN_PII_KEY;
  else process.env.CHECKIN_PII_KEY = prevPiiKey;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function insertReservation(opts: {
  propertyId: number;
  resNo: string;
  checkin: string;
  checkout: string;
}): number {
  const db = getDb();
  const r = db
    .prepare(
      `INSERT INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
         guest_first, guest_last, guest_lang, adults, children, infants
       ) VALUES (?, ?, ?, 'confirmed', 'ABB', ?, ?, 2, 'Lead', 'Guest', 'en', 2, 0, 0)`
    )
    .run(`B24-${opts.resNo}`, opts.resNo, opts.propertyId, opts.checkin, opts.checkout);
  return Number(r.lastInsertRowid);
}

describe('Reports -> Register (3-Year Guest Register & Passport Viewer)', () => {
  it('supports search (lead + companion + CJK), excludes cancelled from CSV/list, handles orphaned reservations, and enforces RBAC + owner-only verified/past edits', async () => {
    const db = getDb();
    const r2 = makeMockR2();
    const props = db.prepare(`SELECT id FROM properties ORDER BY id ASC LIMIT 2`).all() as Array<{ id: number }>;
    const propA = props[0].id;
    const propB = props[1].id;

    // 1. Past-checkout submission on propA (2 guests: overseas lead + JP companion)
    const resPast = insertReservation({ propertyId: propA, resNo: 'RES-PAST-01', checkin: '2026-01-10', checkout: '2026-01-12' });
    const tokPast = ensureCheckinTokenForReservation(db, resPast)!;
    const upPast = createPresignedPassportUpload(
      db,
      resPast,
      tokPast.tokenVersion,
      { contentType: 'image/jpeg', sizeBytes: 4096 },
      { r2Client: r2, nowMs: Date.parse('2026-01-05T00:00:00Z') }
    );
    const subPast = await submitGuestCheckin(
      db,
      resPast,
      tokPast.tokenVersion,
      {
        consentAccepted: true,
        guests: [
          {
            residency: 'non_resident',
            nationality: '',
            fullName: 'Alex Mercer',
            address: '12 Collins St, Melbourne, Australia',
            contact: '+61 400 111 222',
            passportUploadId: upPast.uploadId,
          },
          {
            residency: 'jp_resident',
            nationality: '',
            fullName: '佐藤 花子',
            address: '北海道札幌市中央区大通西1-1',
            contact: '090-1234-5678',
          },
        ],
      },
      { r2Client: r2, nowMs: Date.parse('2026-01-05T01:00:00Z') }
    );

    // 2. Future confirmed submission on propB
    const resFuture = insertReservation({ propertyId: propB, resNo: 'RES-FUT-02', checkin: '2027-02-10', checkout: '2027-02-12' });
    const tokFuture = ensureCheckinTokenForReservation(db, resFuture)!;
    const subFuture = await submitGuestCheckin(
      db,
      resFuture,
      tokFuture.tokenVersion,
      {
        consentAccepted: true,
        guests: [
          {
            residency: 'jp_resident',
            nationality: '',
            fullName: 'Tanaka Kenji',
            address: '東京都渋谷区神南1-1-1',
            contact: '080-5555-6666',
          },
        ],
      },
      { r2Client: r2, nowMs: Date.parse('2026-12-28T01:00:00Z') }
    );

    // 3. Cancelled submission on propA (during 14-day pre-purge window)
    const resCanc = insertReservation({ propertyId: propA, resNo: 'RES-CANC-03', checkin: '2027-03-01', checkout: '2027-03-03' });
    const tokCanc = ensureCheckinTokenForReservation(db, resCanc)!;
    const subCanc = await submitGuestCheckin(
      db,
      resCanc,
      tokCanc.tokenVersion,
      {
        consentAccepted: true,
        guests: [
          {
            residency: 'jp_resident',
            nationality: '',
            fullName: 'Cancelled Ghost',
            address: '大阪府大阪市北区1-1',
            contact: '090-7777-8888',
          },
        ],
      },
      { r2Client: r2, nowMs: Date.parse('2026-12-28T02:00:00Z') }
    );
    db.prepare(`UPDATE checkin_submissions SET cancelled_detected_at = '2026-12-29T00:00:00Z' WHERE id = ?`).run(subCanc.submissionId);

    // Verify migration v23 partial index exists
    const idx = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_checkin_sub_register'`)
      .get() as { name: string } | undefined;
    assert.equal(idx?.name, 'idx_checkin_sub_register');

    // Fix #1: Cancelled booking excluded from both list and statutory CSV
    const ownerList = listHostCheckinRegister(db, {});
    assert.equal(ownerList.total, 2);
    assert.ok(!ownerList.items.some((i) => i.reservationNo === 'RES-CANC-03'));

    const csvAll = exportStatutoryRegisterCsv(db, {});
    assert.ok(!csvAll.includes('Cancelled Ghost'), 'Cancelled booking must NOT appear in statutory CSV');
    assert.ok(csvAll.includes('Alex Mercer'));
    assert.ok(csvAll.includes('Tanaka Kenji'));

    // Companion CJK name search finds subPast even though lead guest is Alex Mercer
    const cjkSearch = listHostCheckinRegister(db, { q: '花子' });
    assert.equal(cjkSearch.total, 1);
    assert.equal(cjkSearch.items[0].submissionId, subPast.submissionId);
    assert.equal(cjkSearch.items[0].passportsUploaded, 1);
    assert.equal(cjkSearch.items[0].passportsRequired, 1);

    // Empty allowedPropertyIds returns 0 items (no leak)
    const emptyMgrList = listHostCheckinRegister(db, { allowedPropertyIds: [] });
    assert.equal(emptyMgrList.total, 0);
    assert.equal(emptyMgrList.items.length, 0);

    // Manager scoped to propA cannot see propB
    const propAMgrList = listHostCheckinRegister(db, { allowedPropertyIds: [propA] });
    assert.equal(propAMgrList.total, 1);
    assert.equal(propAMgrList.items[0].propertyId, propA);
    assert.throws(
      () =>
        getHostCheckinSubmissionById(db, subFuture.submissionId, 'mgr@str.local', {
          actorRole: 'manager',
          allowedPropertyIds: [propA],
        }),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 403
    );

    // Cleaner blocked on detail and passport
    assert.throws(
      () =>
        getHostCheckinSubmissionById(db, subPast.submissionId, 'cleaner@str.local', {
          actorRole: 'cleaner',
          allowedPropertyIds: [propA],
        }),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 403
    );

    // Delete resPast so reservation_id becomes NULL (orphaned statutory record)
    db.prepare(`DELETE FROM reservations WHERE id = ?`).run(resPast);
    const orphanDetail = getHostCheckinSubmissionById(db, subPast.submissionId, 'owner@str.local', {
      actorRole: 'owner',
      nowMs: Date.parse('2026-12-30T00:00:00Z'),
    })!;
    assert.equal(orphanDetail.reservationId, null);
    assert.equal(orphanDetail.guests.length, 2);
    assert.equal(orphanDetail.canEdit, true);

    // Orphaned passport file still resolvable by submissionId, and cross-submission guestId IDOR blocked
    const leadGuestId = orphanDetail.guests[0].id;
    const passportMeta = getHostPassportFileMetaBySubmission(db, subPast.submissionId, leadGuestId, {
      actorRole: 'owner',
    });
    assert.ok(passportMeta && passportMeta.r2Key.includes('passports/'));
    const crossIdor = getHostPassportFileMetaBySubmission(db, subFuture.submissionId, leadGuestId, {
      actorRole: 'owner',
    });
    assert.equal(crossIdor, null);

    // Fix #2: Manager blocked from editing past-checkout OR verified records; owner allowed & logs changedFields with zero PII
    assert.throws(
      () =>
        updateHostCheckinGuestsById(
          db,
          subPast.submissionId,
          [
            {
              id: leadGuestId,
              fullName: 'Tampered',
              residency: 'non_resident',
              address: '12 Collins St, Melbourne, Australia',
              contact: '+61 400 111 222',
            },
          ],
          'mgr@str.local',
          { actorRole: 'manager', allowedPropertyIds: [propA], nowMs: Date.parse('2026-12-30T00:00:00Z') }
        ),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 403 && err.code === 'OWNER_ONLY_EDIT'
    );

    const editRes = updateHostCheckinGuestsById(
      db,
      subPast.submissionId,
      [
        {
          id: leadGuestId,
          fullName: 'Alex Mercer-Smith',
          residency: 'non_resident',
          address: '12 Collins St, Melbourne, Australia',
          contact: '+61 400 111 222',
        },
      ],
      'owner@str.local',
      { actorRole: 'owner', nowMs: Date.parse('2026-12-30T00:00:00Z') }
    );
    assert.deepEqual(editRes.changedFields, ['fullName']);

    const auditRow = db
      .prepare(`SELECT after_json FROM audit_log WHERE action = 'checkin_guests_edited' ORDER BY id DESC LIMIT 1`)
      .get() as { after_json: string };
    assert.ok(auditRow.after_json.includes('"fullName"'));
    assert.ok(!auditRow.after_json.includes('Mercer'), 'Audit log must contain zero guest PII');

    // Verify subFuture, confirm CSV status filter works, and confirm manager cannot edit verified future stay
    verifyCheckinSubmissionById(db, subFuture.submissionId, 'owner@str.local', { actorRole: 'owner' });
    const csvVerified = exportStatutoryRegisterCsv(db, { status: 'verified' });
    assert.ok(csvVerified.includes('Tanaka Kenji'));
    assert.ok(!csvVerified.includes('Alex Mercer-Smith'));

    const futureDetailForMgr = getHostCheckinSubmissionById(db, subFuture.submissionId, 'mgr@str.local', {
      actorRole: 'manager',
      allowedPropertyIds: [propB],
      nowMs: Date.parse('2026-12-30T00:00:00Z'),
    })!;
    assert.equal(futureDetailForMgr.canEdit, false);

    // Fix #2: Superseded submission (is_latest = 0) cannot be viewed or verified
    db.prepare(`UPDATE checkin_submissions SET is_latest = 0 WHERE id = ?`).run(subPast.submissionId);
    assert.equal(getHostCheckinSubmissionById(db, subPast.submissionId), null);
    assert.throws(
      () => verifyCheckinSubmissionById(db, subPast.submissionId, 'owner@str.local'),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 404
    );
  });

  it('triggers burst passport view alert on >15 views within 5 minutes and respects cooldown', () => {
    const baseMs = Date.parse('2026-12-31T00:00:00Z');
    const actor = `burst-test-${Date.now()}@str.local`;
    for (let i = 0; i < 15; i++) {
      assert.equal(recordPassportViewAndCheckBurst(actor, baseMs + i * 1000), false);
    }
    // 16th view within 5 minutes triggers alert
    assert.equal(recordPassportViewAndCheckBurst(actor, baseMs + 20_000), true);
    // 17th view within cooldown does not re-spam
    assert.equal(recordPassportViewAndCheckBurst(actor, baseMs + 25_000), false);
  });

  it('Register v2: lists all confirmed & archived reservations without check-in, strips manager financials, marks purged stays, escapes SQL LIKE, lazy-loads messages, and degrades gracefully without PII key', async () => {
    const db = getDb();
    db.exec('DELETE FROM reservations');
    const r2 = makeMockR2();
    const props = db.prepare(`SELECT id FROM properties ORDER BY id ASC LIMIT 2`).all() as Array<{ id: number }>;
    const propA = props[0].id;
    const propB = props[1].id;

    // Verify migration v24 partial index exists
    const idx24 = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_res_register_order'`)
      .get() as { name: string } | undefined;
    assert.equal(idx24?.name, 'idx_res_register_order');

    // 1. Past archived reservation WITHOUT online check-in (has financials, notes, email, phone, and a message)
    const resNoCheckin = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
             guest_first, guest_last, guest_lang, adults, children, infants,
             email, phone, payout, subtotal, cleaning_fee, margin, clean_status, manual_notes
           ) VALUES ('B24-ARCH-1', 'ARCH-100', ?, 'archived', 'BKG', '2026-02-01', '2026-02-04', 3,
                     'Emily', 'Watson', 'en', 2, 1, 0, 'emily@example.com', '+61-412-345-678',
                     120000, 100000, 20000, 85000, 'Done', 'VIP repeat guest')`
        )
        .run(propA).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO messages (reservation_id, direction, source, sent_at, body_original)
       VALUES (?, 'guest', 'beds24', '2026-01-20T09:00:00Z', 'Hi, attached our passport by email.')`
    ).run(resNoCheckin);

    // 2. Past confirmed reservation WITH a purged 3-year check-in submission
    const resPurged = insertReservation({ propertyId: propA, resNo: 'RES-PURGED-2', checkin: '2023-01-05', checkout: '2023-01-07' });
    const tokPurged = ensureCheckinTokenForReservation(db, resPurged)!;
    const subPurged = await submitGuestCheckin(
      db,
      resPurged,
      tokPurged.tokenVersion,
      {
        consentAccepted: true,
        guests: [
          {
            residency: 'jp_resident',
            nationality: '',
            fullName: 'Old Guest',
            address: '北海道札幌市1-1-1',
            contact: '090-1111-2222',
          },
        ],
      },
      { r2Client: r2, nowMs: Date.parse('2023-01-01T00:00:00Z') }
    );
    db.prepare(`UPDATE checkin_submissions SET purged_at = '2026-03-01T00:00:00Z' WHERE id = ?`).run(subPurged.submissionId);

    // 3. Future confirmed reservation WITH submitted check-in (companion CJK name) on propB
    const resWithSub = insertReservation({ propertyId: propB, resNo: 'RES-ACTIVE-3', checkin: '2027-02-15', checkout: '2027-02-18' });
    const tokWithSub = ensureCheckinTokenForReservation(db, resWithSub)!;
    await submitGuestCheckin(
      db,
      resWithSub,
      tokWithSub.tokenVersion,
      {
        consentAccepted: true,
        guests: [
          {
            residency: 'jp_resident',
            nationality: '',
            fullName: '高橋 健太',
            address: '東京都港区1-2-3',
            contact: '080-9999-0000',
          },
        ],
      },
      { r2Client: r2, nowMs: Date.parse('2026-12-30T00:00:00Z') }
    );

    // 4. Cancelled & enquiry bookings must NOT appear in Register
    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, guest_lang, adults, children, infants)
       VALUES ('B24-CANC-9', 'CANC-999', ?, 'cancelled', 'ABB', '2026-05-01', '2026-05-02', 1, 'Ghost', 'Cancel', 'en', 2, 0, 0)`
    ).run(propA);

    const nowMs = Date.parse('2026-12-31T00:00:00Z');

    // Owner sees all 3 non-cancelled reservations (including no-checkin + purged + active)
    const ownerAll = listAllReservationsRegister(db, { actorRole: 'owner', nowMs });
    assert.equal(ownerAll.total, 3);
    const archItem = ownerAll.items.find((i) => i.reservationId === resNoCheckin)!;
    assert.equal(archItem.checkinStatus, 'none');
    assert.equal(archItem.payout, 120000);
    const purgedItem = ownerAll.items.find((i) => i.reservationId === resPurged)!;
    assert.equal(purgedItem.checkinStatus, 'purged');

    // Scope = past returns only checkout < 2026-12-31 (excludes 2027-02-18)
    const pastOnly = listAllReservationsRegister(db, { actorRole: 'owner', scope: 'past', nowMs });
    assert.equal(pastOnly.total, 2);
    assert.ok(!pastOnly.items.some((i) => i.reservationId === resWithSub));

    // Fix #1: Non-owner manager gets payout=null in list and financials=null in detail
    const mgrList = listAllReservationsRegister(db, {
      actorRole: 'manager',
      allowedPropertyIds: [propA],
      nowMs,
    });
    assert.equal(mgrList.total, 2);
    assert.equal(mgrList.items.find((i) => i.reservationId === resNoCheckin)!.payout, null);

    const mgrDetail = getRegisterRecordDetail(db, `res:${resNoCheckin}`, 'mgr@str.local', {
      actorRole: 'manager',
      allowedPropertyIds: [propA],
      nowMs,
    })!;
    assert.equal(mgrDetail.financials, null);
    assert.equal(mgrDetail.manualNotes, 'VIP repeat guest');
    assert.equal(mgrDetail.messageCount, 1);
    assert.equal(mgrDetail.canCopyCheckinLink, false); // archived/past -> never show link

    // Owner detail DOES include financials
    const ownerDetail = getRegisterRecordDetail(db, `res:${resNoCheckin}`, 'owner@str.local', {
      actorRole: 'owner',
      nowMs,
    })!;
    assert.equal(ownerDetail.financials?.payout, 120000);
    assert.equal(ownerDetail.financials?.margin, 85000);

    // Fix #2: Single key validation & messages lazy-load + audit logs
    assert.equal(parseRegisterKey('bad:123'), null);
    assert.throws(
      () => getRegisterRecordDetail(db, 'res:1&sub:2', 'owner@str.local'),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 400
    );
    const msgs = getRegisterRecordMessages(db, resNoCheckin, 'owner@str.local', { actorRole: 'owner' })!;
    assert.equal(msgs.length, 1);
    assert.ok(msgs[0].bodyOriginal.includes('attached our passport'));
    const msgAudit = db
      .prepare(`SELECT action FROM audit_log WHERE action = 'register_messages_viewed' ORDER BY id DESC LIMIT 1`)
      .get() as { action: string } | undefined;
    assert.equal(msgAudit?.action, 'register_messages_viewed');

    // Fix #4: Hybrid search matches email, encrypted CJK guest name, AND escapes SQL LIKE wildcards ('%%')
    const byEmail = listAllReservationsRegister(db, { actorRole: 'owner', q: 'emily@example', nowMs });
    assert.equal(byEmail.total, 1);
    assert.equal(byEmail.items[0].reservationId, resNoCheckin);

    const byEncryptedCjk = listAllReservationsRegister(db, { actorRole: 'owner', q: '高橋', nowMs });
    assert.equal(byEncryptedCjk.total, 1);
    assert.equal(byEncryptedCjk.items[0].reservationId, resWithSub);

    const wildcardProbe = listAllReservationsRegister(db, { actorRole: 'owner', q: '%%', nowMs });
    assert.equal(wildcardProbe.total, 0, 'SQL LIKE wildcards must be escaped');

    // Fix #6: Missing CHECKIN_PII_KEY degrades gracefully to [LOCKED] instead of 503
    delete process.env.CHECKIN_PII_KEY;
    const lockedList = listAllReservationsRegister(db, { actorRole: 'owner', nowMs });
    assert.equal(lockedList.total, 3);
    const lockedDetail = getRegisterRecordDetail(db, `res:${resWithSub}`, 'owner@str.local', {
      actorRole: 'owner',
      nowMs,
    })!;
    assert.equal(lockedDetail.checkin?.guests[0].fullName, '[LOCKED]');
  });
});
