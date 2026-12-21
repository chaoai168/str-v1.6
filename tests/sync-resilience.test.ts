import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { runIncrementalSync, syncMessagesOnly } from '../src/lib/services/beds24';
import { consolidateCanonicalProperties } from '../src/lib/services/import-legacy';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-sync-resilience-'));
  const dbPath = path.join(dir, 'str-unified-test-sync.sqlite');
  process.env.STR_DB_PATH = dbPath;
  process.env.BEDS24_REFRESH_TOKEN = 'test-refresh-token-1234567890';
  closeDbForTests();
  const db = getDb();
  seedDatabase({ forceDemoData: false });
  consolidateCanonicalProperties(db);

  // Pick two canonical properties with distinct Beds24 property IDs
  const allProps = db
    .prepare(
      `SELECT id, code, beds24_property_id, beds24_room_id
       FROM properties
       WHERE active = 1 AND beds24_property_id IS NOT NULL AND beds24_room_id IS NOT NULL
       ORDER BY id ASC`
    )
    .all() as Array<{ id: number; code: string; beds24_property_id: string; beds24_room_id: string }>;

  const prop1 = allProps[0];
  const prop2 = allProps.find((p) => p.beds24_property_id !== prop1.beds24_property_id);
  assert.ok(prop1 && prop2, 'Expected at least 2 canonical properties with distinct Beds24 property IDs');

  // Prevent daily 365-day price sync during these focused booking/message sync tests
  const freshIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (key, value_json, updated_at)
     VALUES ('last_daily_prices_sync_at', ?, ?), ('messages_backfill_done_at', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(JSON.stringify(freshIso), freshIso, JSON.stringify(freshIso), freshIso);

  return {
    db,
    prop1,
    prop2,
    cleanup: () => {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      delete process.env.BEDS24_REFRESH_TOKEN;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'x-five-min-limit-remaining': '90',
      ...headers,
    },
  });
}

describe('Beds24 Booking & Message Sync Resilience (Fix #1)', () => {
  it('cleanly cancels a booking with unsent drafts without crashing or dropping sibling bookings', async () => {
    const env = makeTempDb();
    const origFetch = globalThis.fetch;
    try {
      const { db, prop1, prop2 } = env;

      // Existing confirmed booking with unsent drafts AND an older sent draft
      const resIns = db
        .prepare(
          `INSERT INTO reservations (
             beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
             guest_first, guest_last, guest_lang
           ) VALUES ('B24-CANCEL-1', 'OTA-C1', ?, 'confirmed', 'ABB', '2027-01-10', '2027-01-12', 2, 'Alice', 'Cancel', 'en')`
        )
        .run(prop1.id);
      const cancelResId = Number(resIns.lastInsertRowid);

      db.prepare(
        `INSERT INTO drafts (reservation_id, template_key, origin, language, body, state)
         VALUES
           (?, 'AI_Draft', 'ai', 'en', 'Unsent AI draft', 'draft'),
           (?, 'AI_Instr', 'manual', 'en', 'Offer late checkout', 'draft'),
           (?, 'R_Cfm', 'template', 'en', 'Already sent confirmation', 'sent')`
      ).run(cancelResId, cancelResId, cancelResId);

      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) {
          return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        }
        if (url.includes('/bookings/messages')) {
          return jsonResponse({ data: [] });
        }
        if (url.includes('/bookings') && url.includes('status=cancelled')) {
          return jsonResponse({
            data: [
              {
                id: 'B24-CANCEL-1',
                apiReference: 'OTA-C1',
                propertyId: prop1.beds24_property_id,
                roomId: prop1.beds24_room_id,
                status: 'cancelled',
                channel: 'airbnb',
                arrival: '2027-01-10',
                departure: '2027-01-12',
                firstName: 'Alice',
                lastName: 'Cancel',
                numAdult: 2,
                numChild: 0,
              },
            ],
          });
        }
        if (url.includes('/bookings')) {
          return jsonResponse({
            data: [
              {
                id: 'B24-NEW-2',
                apiReference: 'OTA-N2',
                propertyId: prop2.beds24_property_id,
                roomId: prop2.beds24_room_id,
                status: 'confirmed',
                channel: 'booking',
                arrival: '2027-01-15',
                departure: '2027-01-18',
                firstName: 'Bob',
                lastName: 'New',
                numAdult: 4,
                numChild: 0,
              },
            ],
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      const summary = await runIncrementalSync(db);
      assert.equal(summary.mode, 'LIVE');
      assert.equal(summary.updated, 2);

      const cancelledRow = db
        .prepare(`SELECT status FROM reservations WHERE id = ?`)
        .get(cancelResId) as { status: string };
      assert.equal(cancelledRow.status, 'cancelled');

      const remainingDrafts = db
        .prepare(`SELECT state, template_key FROM drafts WHERE reservation_id = ? ORDER BY id ASC`)
        .all(cancelResId) as Array<{ state: string; template_key: string }>;
      assert.deepEqual(
        remainingDrafts.map((d) => ({ ...d })),
        [{ state: 'sent', template_key: 'R_Cfm' }]
      );

      // Sibling new booking in the same sync batch was committed
      const newRow = db
        .prepare(`SELECT status, property_id FROM reservations WHERE beds24_ref = 'B24-NEW-2'`)
        .get() as { status: string; property_id: number } | undefined;
      assert.ok(newRow);
      assert.equal(newRow.status, 'confirmed');
      assert.equal(newRow.property_id, prop2.id);

      // Sync watermark advanced after commit
      const watermark = db
        .prepare(`SELECT value_json FROM settings WHERE key = 'last_bookings_sync_at'`)
        .get() as { value_json: string } | undefined;
      assert.ok(watermark?.value_json);
    } finally {
      globalThis.fetch = origFetch;
      env.cleanup();
    }
  });

  it('does NOT advance last_bookings_sync_at if the booking sync transaction rolls back', async () => {
    const env = makeTempDb();
    const origFetch = globalThis.fetch;
    try {
      const { db, prop1 } = env;
      const priorIso = '2026-12-20T00:00:00.000Z';
      db.prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES ('last_bookings_sync_at', ?, ?), ('last_full_bookings_sync_at', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      ).run(JSON.stringify(priorIso), priorIso, JSON.stringify(priorIso), priorIso);

      // Simulate an unexpected DB failure during booking transaction
      db.exec(`
        CREATE TRIGGER fail_on_bad_booking
        BEFORE INSERT ON reservations
        WHEN NEW.beds24_ref = 'B24-BOOM'
        BEGIN
          SELECT RAISE(ABORT, 'simulated_mid_tx_failure');
        END;
      `);

      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) {
          return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        }
        if (url.includes('/bookings') && url.includes('status=cancelled')) {
          return jsonResponse({ data: [] });
        }
        if (url.includes('/bookings')) {
          return jsonResponse({
            data: [
              {
                id: 'B24-GOOD-1',
                apiReference: 'OTA-G1',
                propertyId: prop1.beds24_property_id,
                roomId: prop1.beds24_room_id,
                status: 'confirmed',
                channel: 'airbnb',
                arrival: '2027-02-01',
                departure: '2027-02-03',
                firstName: 'Good',
                lastName: 'Guest',
              },
              {
                id: 'B24-BOOM',
                apiReference: 'OTA-BOOM',
                propertyId: prop1.beds24_property_id,
                roomId: prop1.beds24_room_id,
                status: 'confirmed',
                channel: 'airbnb',
                arrival: '2027-02-04',
                departure: '2027-02-06',
                firstName: 'Boom',
                lastName: 'Guest',
              },
            ],
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      await assert.rejects(() => runIncrementalSync(db), /simulated_mid_tx_failure/);

      // Booking batch rolled back cleanly
      const rolledBack = db
        .prepare(`SELECT id FROM reservations WHERE beds24_ref = 'B24-GOOD-1'`)
        .get();
      assert.equal(rolledBack, undefined);

      // Watermark MUST remain at priorIso so the next sync retries the exact same window
      const watermark = db
        .prepare(`SELECT value_json FROM settings WHERE key = 'last_bookings_sync_at'`)
        .get() as { value_json: string };
      assert.equal(JSON.parse(watermark.value_json), priorIso);
    } finally {
      globalThis.fetch = origFetch;
      env.cleanup();
    }
  });

  it('flags needs_reply and clears reply_not_required per property batch even when a later property fails', async () => {
    const env = makeTempDb();
    const origFetch = globalThis.fetch;
    try {
      const { db, prop1, prop2 } = env;

      // Keep only prop1 and prop2 in the message poll loop so ordering is deterministic
      db.prepare(`UPDATE properties SET beds24_property_id = NULL WHERE id NOT IN (?, ?)`).run(prop1.id, prop2.id);

      // Confirmed booking previously marked reply_not_required = 1
      const confirmedIns = db
        .prepare(
          `INSERT INTO reservations (
             beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
             guest_first, guest_last, reply_not_required, needs_reply
           ) VALUES ('B24-MSG-1', 'OTA-M1', ?, 'confirmed', 'ABB', '2027-01-20', '2027-01-22', 2, 'Ken', 'Guest', 1, 0)`
        )
        .run(prop1.id);
      const confirmedId = Number(confirmedIns.lastInsertRowid);

      // Retired enquiry under property 1
      const enqIns = db
        .prepare(
          `INSERT INTO reservations (
             beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
             guest_first, guest_last, reply_not_required, needs_reply, retired_at
           ) VALUES ('B24-ENQ-1', 'OTA-E1', ?, 'enquiry', 'ABB', '2027-01-25', '2027-01-27', 2, 'Mika', 'Enq', 1, 0, '2026-12-01T00:00:00.000Z')`
        )
        .run(prop1.id);
      const enquiryId = Number(enqIns.lastInsertRowid);

      const recentTime = new Date().toISOString();

      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) {
          return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        }
        if (url.includes(`propertyId=${prop1.beds24_property_id}`)) {
          return jsonResponse({
            data: [
              {
                id: 'MSG-NEW-1',
                bookingId: 'B24-MSG-1',
                source: 'guest',
                time: recentTime,
                message: 'Hi, what is the door code?',
              },
              {
                id: 'MSG-NEW-2',
                bookingId: 'B24-ENQ-1',
                source: 'guest',
                time: recentTime,
                message: 'Is early check-in possible?',
              },
            ],
          });
        }
        if (url.includes(`propertyId=${prop2.beds24_property_id}`)) {
          // Simulate Beds24 low-credit stop on property #2
          return jsonResponse({ data: [] }, 200, { 'x-five-min-limit-remaining': '10' });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      await assert.rejects(() => syncMessagesOnly(db), /Beds24 API credits low/);

      // Property #1's messages MUST already be flagged needs_reply=1 and RNR cleared (not buried!)
      const cRow = db
        .prepare(`SELECT reply_not_required, needs_reply FROM reservations WHERE id = ?`)
        .get(confirmedId) as { reply_not_required: number; needs_reply: number };
      assert.deepEqual({ ...cRow }, { reply_not_required: 0, needs_reply: 1 });

      const eRow = db
        .prepare(`SELECT reply_not_required, needs_reply, retired_at FROM reservations WHERE id = ?`)
        .get(enquiryId) as { reply_not_required: number; needs_reply: number; retired_at: string | null };
      assert.deepEqual({ ...eRow }, { reply_not_required: 0, needs_reply: 1, retired_at: null });
    } finally {
      globalThis.fetch = origFetch;
      env.cleanup();
    }
  });
});
