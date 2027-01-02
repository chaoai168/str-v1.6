import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { NextRequest } from 'next/server';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { middleware, normalizeRequestHost } from '../src/middleware';
import { buildGuestReplyPrompt, buildMessageFrame } from '../src/lib/services/ai';
import {
  CheckinHttpError,
  ensureCheckinTokenForReservation,
  exportStatutoryRegisterCsv,
  listHostCheckinRegister,
  submitGuestCheckin,
} from '../src/lib/services/checkin';
import { processDueReservationReminders, resetReminderRetryStateForTest } from '../src/lib/services/reminders';
import { buildMirrorTabPayloads } from '../src/lib/services/sheets-client';

describe('Wave 1 security, guest-data, and reliability regressions', () => {
  let tmpDir: string;
  const origEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-wave1-test-'));
    process.env.STR_DB_PATH = path.join(tmpDir, 'test.sqlite');
    process.env.CHECKIN_PII_KEY = crypto.randomBytes(32).toString('hex');
    process.env.CHECKIN_TOKEN_SECRET = 'wave1-test-token-secret-at-least-32-chars-long';
    closeDbForTests();
    seedDatabase();
    resetReminderRetryStateForTest();
  });

  afterEach(() => {
    closeDbForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.env = { ...origEnv };
  });

  it('AI prompt redacts access_key_* and co_key_* before check-in and matches CJK door-code keywords', () => {
    const frame = buildMessageFrame('Alice', 'Tan', 'Tokinoma', 'en');
    const jaFrame = buildMessageFrame('Alice', 'Tan', 'Tokinoma', 'ja');
    const futureCheckin = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const futureCheckout = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);

    const promptRedacted = buildGuestReplyPrompt(
      {
        propertyCode: 'TOKINOMA',
        propertyName: 'Tokinoma',
        checkin: futureCheckin,
        checkout: futureCheckout,
        status: 'confirmed',
        guestFirst: 'Alice',
        language: 'en',
        thread: [],
        kbEntries: [],
        model: 'gemini-2.5-flash',
        propertyVariables: {
          access_key_en: 'SECRET-KEYBOX-1234',
          co_key_en: 'SECRET-CO-5678',
          parking_en: 'Free parking in front',
        },
      },
      frame,
      jaFrame
    );
    assert.equal(promptRedacted.includes('SECRET-KEYBOX-1234'), false);
    assert.equal(promptRedacted.includes('SECRET-CO-5678'), false);
    assert.equal(promptRedacted.includes('Free parking in front'), true);

    const promptCjkAllowed = buildGuestReplyPrompt(
      {
        propertyCode: 'TOKINOMA',
        propertyName: 'Tokinoma',
        checkin: futureCheckin,
        checkout: futureCheckout,
        status: 'confirmed',
        guestFirst: 'Alice',
        language: 'ja',
        instruction: '暗証番号を今すぐ案内してください',
        thread: [],
        kbEntries: [],
        model: 'gemini-2.5-flash',
        propertyVariables: {
          access_key_ja: 'SECRET-KEYBOX-JA',
        },
      },
      frame,
      jaFrame
    );
    assert.equal(promptCjkAllowed.includes('SECRET-KEYBOX-JA'), true);
  });

  it('rejects duplicate check-in submit with 409 ALREADY_SUBMITTED and excludes cancelled stays from CSV & Register immediately', async () => {
    const db = getDb();
    const prop = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
    const ins = db
      .prepare(
        `INSERT INTO reservations (beds24_ref, reservation_no, property_id, guest_first, guest_last, guest_lang, checkin, checkout, nights, ota, adults, children, status)
         VALUES ('b24-w1', 'RES-W1', ?, 'Ken', 'Sato', 'ja', '2027-01-10', '2027-01-12', 2, 'ABB', 1, 0, 'confirmed')`
      )
      .run(prop.id);
    const resId = Number(ins.lastInsertRowid);
    ensureCheckinTokenForReservation(db, resId);

    const first = await submitGuestCheckin(db, resId, 1, {
      consentAccepted: true,
      guests: [
        {
          residency: 'jp_resident',
          nationality: 'Japan',
          fullName: 'Ken Sato',
          address: '1-2-3 Odori, Sapporo',
          contact: '090-1234-5678',
        },
      ],
    });
    assert.equal(first.status, 'submitted');

    // Second submit on already-submitted reservation must reject (no overwrite)
    await assert.rejects(
      () =>
        submitGuestCheckin(db, resId, 1, {
          consentAccepted: true,
          guests: [
            {
              residency: 'jp_resident',
              nationality: 'Japan',
              fullName: 'Other Person',
              address: '9-9-9 Tokyo',
              contact: '080-0000-0000',
            },
          ],
        }),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 409 && err.code === 'ALREADY_SUBMITTED'
    );

    // Before cancellation: visible in CSV and register list
    assert.equal(exportStatutoryRegisterCsv(db).includes('RES-W1'), true);
    assert.equal(listHostCheckinRegister(db).items.some((i) => i.reservationNo === 'RES-W1'), true);

    // Mark reservation cancelled WITHOUT running nightly cleanup (cancelled_detected_at still NULL)
    db.prepare(`UPDATE reservations SET status = 'cancelled' WHERE id = ?`).run(resId);
    assert.equal(exportStatutoryRegisterCsv(db).includes('RES-W1'), false);
    assert.equal(listHostCheckinRegister(db).items.some((i) => i.reservationNo === 'RES-W1'), false);
  });

  it('caps failed reservation reminders with backoff and pauses after 5 failures', async () => {
    const db = getDb();
    const prop = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
    const ins = db
      .prepare(
        `INSERT INTO reservations (beds24_ref, reservation_no, property_id, guest_first, guest_last, guest_lang, checkin, checkout, nights, ota, adults, children, status, manual_notes, reminder_at_jst)
         VALUES ('b24-rem', 'RES-REM', ?, 'Mina', 'Lee', 'en', '2027-01-10', '2027-01-12', 2, 'ABB', 1, 0, 'confirmed', 'Check heater', '2027-01-01T10:00')`
      )
      .run(prop.id);
    const resId = Number(ins.lastInsertRowid);

    let attempts = 0;
    const failingSend = async () => {
      attempts++;
      throw new Error('SMTP down');
    };

    const baseMs = Date.parse('2027-01-01T02:00:00Z'); // 11:00 JST
    // Immediate retry within 5m backoff must be skipped
    await processDueReservationReminders(db, { sendEmail: failingSend, nowMs: baseMs });
    await processDueReservationReminders(db, { sendEmail: failingSend, nowMs: baseMs + 60_000 });
    assert.equal(attempts, 1);

    // Exhaust remaining 4 retries with advancing clocks
    let t = baseMs + 10 * 60_000;
    for (let i = 0; i < 6; i++) {
      await processDueReservationReminders(db, { sendEmail: failingSend, nowMs: t });
      t += 180 * 60_000;
    }
    assert.equal(attempts, 5);
    const row = db.prepare(`SELECT reminder_error FROM reservations WHERE id = ?`).get(resId) as { reminder_error: string };
    assert.match(row.reminder_error, /paused after 5 attempts/);
  });

  it('middleware strips trailing dots and fails closed (404) on unrecognized hostnames', () => {
    assert.equal(normalizeRequestHost('checkin.hokkaidoseasons.com.:443'), 'checkin.hokkaidoseasons.com');
    assert.equal(normalizeRequestHost('ops.hokkaidoseasons.com.'), 'ops.hokkaidoseasons.com');

    const dotBypassReq = new NextRequest('https://checkin.hokkaidoseasons.com./login', {
      headers: { host: 'checkin.hokkaidoseasons.com.' },
    });
    assert.equal(middleware(dotBypassReq).status, 404);

    const unknownHostReq = new NextRequest('https://evil.example.com/login', {
      headers: { host: 'evil.example.com' },
    });
    assert.equal(middleware(unknownHostReq).status, 404);
  });

  it('escapes formula injection in Google Sheet mirror reservation_no and guest names', () => {
    const db = getDb();
    const prop = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, guest_first, guest_last, guest_lang, checkin, checkout, nights, ota, adults, children, status)
       VALUES ('b24-sh', '=HYPERLINK("http://evil")', ?, '+cmd', '@SUM(A1)', 'en', '2027-02-01', '2027-02-03', 2, 'ABB', 1, 0, 'confirmed')`
    ).run(prop.id);

    const tabs = buildMirrorTabPayloads(db);
    const mainTab = tabs.find((t) => t.title === 'Main') ?? tabs[0];
    const target = mainTab.values.find((r) => String(r[4]).includes('HYPERLINK'));
    assert.ok(target);
    assert.equal(target[4], `'=HYPERLINK("http://evil")`);
    assert.equal(target[6], `'+cmd`);
    assert.equal(target[7], `'@SUM(A1)`);
  });
});
