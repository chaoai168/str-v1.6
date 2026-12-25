import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { processDueReservationReminders, type CloudflareEmailPayload } from '../src/lib/services/reminders';
import {
  getReservationDetail,
  updateManualNotes,
  updateReservationEditableFields,
} from '../src/lib/services/reservations';
import type { UserSessionInfo } from '../src/lib/types';

const ownerUser: UserSessionInfo = {
  id: 1,
  email: 'owner@test.local',
  name: 'Owner',
  role: 'owner',
  uiLang: 'en',
  canPostPrices: true,
  allowedPropertyIds: [],
};

function withTempDb(fn: () => Promise<void> | void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-reminder-test-'));
  const dbPath = path.join(dir, 'str-unified-test-reminder.sqlite');
  const prev = process.env.STR_DB_PATH;
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  seedDatabase({ forceDemoData: false });
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      closeDbForTests();
      if (prev === undefined) delete process.env.STR_DB_PATH;
      else process.env.STR_DB_PATH = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('Reservation Reminder emails note at exact JST time once and re-arms cleanly on edit', async () => {
  await withTempDb(async () => {
    const db = getDb();
    const prop = db.prepare('SELECT id, name_en FROM properties WHERE active = 1 ORDER BY id LIMIT 1').get() as {
      id: number;
      name_en: string;
    };
    assert.ok(prop);

    const ins = db
      .prepare(
        `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, adults, children)
         VALUES ('B-REM-1', 'RES-REM-1', ?, 'confirmed', 'ABB', '2027-01-10', '2027-01-13', 3, 'Kenji', 'Sato', 2, 0)`
      )
      .run(prop.id);
    const resId = Number(ins.lastInsertRowid);

    // Invalid reminder format rejected
    assert.throws(
      () => updateReservationEditableFields(db, ownerUser, resId, { reminderAtJst: '2027/01/09 09:00' }),
      /valid JST/
    );

    updateManualNotes(db, ownerUser, resId, 'Prepare extra futon and baby crib');
    updateReservationEditableFields(db, ownerUser, resId, { reminderAtJst: '2027-01-09T09:00' });

    const sentEmails: CloudflareEmailPayload[] = [];
    const mockSend = async (payload: CloudflareEmailPayload) => {
      sentEmails.push(payload);
      return { messageId: `msg-${sentEmails.length}` };
    };

    // 08:59 JST (2027-01-08T23:59:00Z) -> NOT due yet
    const beforeMs = Date.parse('2027-01-08T23:59:00Z');
    const c1 = await processDueReservationReminders(db, { sendEmail: mockSend, nowMs: beforeMs });
    assert.equal(c1, 0);
    assert.equal(sentEmails.length, 0);

    // 09:00 JST (2027-01-09T00:00:00Z) -> DUE, sends exactly 1 email
    const dueMs = Date.parse('2027-01-09T00:00:00Z');
    const c2 = await processDueReservationReminders(db, { sendEmail: mockSend, nowMs: dueMs });
    assert.equal(c2, 1);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].from, 'info@hokkaidoseasons.com');
    assert.equal(sentEmails[0].to, 'hokkaidoseasons@gmail.com');
    assert.match(sentEmails[0].subject, /\[Reminder\]/);
    assert.match(sentEmails[0].text, /Prepare extra futon and baby crib/);

    // Second run at 09:03 JST -> strictly 0 duplicates
    const c3 = await processDueReservationReminders(db, { sendEmail: mockSend, nowMs: dueMs + 180_000 });
    assert.equal(c3, 0);
    assert.equal(sentEmails.length, 1);

    // Detail reflects sent state
    const detail1 = getReservationDetail(db, ownerUser, resId);
    assert.equal(detail1?.reservation.reminder_at_jst, '2027-01-09T09:00');
    assert.ok(detail1?.reservation.reminder_sent_at);
    assert.equal(detail1?.reservation.reminder_error, null);

    // Updating reminder time re-arms it cleanly
    updateReservationEditableFields(db, ownerUser, resId, { reminderAtJst: '2027-01-09T14:30' });
    const detail2 = getReservationDetail(db, ownerUser, resId);
    assert.equal(detail2?.reservation.reminder_sent_at, null);

    // 14:30 JST (2027-01-09T05:30:00Z) -> fires again
    const c4 = await processDueReservationReminders(db, {
      sendEmail: mockSend,
      nowMs: Date.parse('2027-01-09T05:30:00Z'),
    });
    assert.equal(c4, 1);
    assert.equal(sentEmails.length, 2);
  });
});
