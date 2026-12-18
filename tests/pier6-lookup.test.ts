import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { buildPier6ResLookupRows, syncPier6ResLookupSheet } from '../src/lib/services/pier6-lookup';

function makeTempDb(): { cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-v15-pier6-lookup-'));
  const dbPath = path.join(dir, 'str-unified-test-pier6-lookup.sqlite');
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  getDb();
  seedDatabase({ forceDemoData: false });
  return {
    cleanup: () => {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('PIER6 Res_Lookup Auto-Sync', () => {
  it('includes only confirmed PIER6 bookings with checkout >= today JST, trimmed OTA ref, and accurate guest count', async () => {
    const env = makeTempDb();
    try {
      const db = getDb();
      db.exec('DELETE FROM reservations');
      const pier101 = db.prepare(`SELECT id FROM properties WHERE code = 'PIER6-101'`).get() as { id: number };
      const pier203 = db.prepare(`SELECT id FROM properties WHERE code = 'PIER6-203'`).get() as { id: number };
      const tokinoma = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };

      const insertRes = db.prepare(
        `INSERT INTO reservations (
          beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
          guest_first, guest_last, guest_lang, adults, children, act_ttl
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en', ?, ?, ?)`
      );

      // Before 10:00 AM JST (09:59 JST = 00:59 UTC): checkout today ('2026-12-17') is still INCLUDED
      const before10amMs = Date.parse('2026-12-17T00:59:00Z');
      // At/after 10:00 AM JST (10:00 JST = 01:00 UTC): checkout today ('2026-12-17') is EXCLUDED
      const at10amMs = Date.parse('2026-12-17T01:00:00Z');

      // 1. Active confirmed PIER6 Airbnb booking (checkout today JST -> included before 10am, excluded at/after 10am)
      insertRes.run('B24-1', '  HMRJQBN8A3  ', pier101.id, 'confirmed', 'ABB', '2026-12-15', '2026-12-17', 2, 'Walter', 'Ruiz', 2, 2, null);
      // 2. Upcoming confirmed PIER6 Booking.com with host-edited act_ttl=5 (INCLUDED, uses act_ttl)
      insertRes.run('B24-2', '6249246943', pier203.id, 'confirmed', 'BKG', '2026-12-28', '2027-01-04', 7, 'Hiromichi', 'Kobayashi', 3, 1, 5);
      // 3. Direct PIER6 booking with empty reservation_no -> falls back to beds24_ref, 0 adults+children clamped to 1
      insertRes.run('B24-DIRECT-99', '', pier101.id, 'confirmed', 'DIR', '2026-12-20', '2026-12-22', 2, 'Direct', 'Guest', 0, 0, null);
      // 4. Past PIER6 booking (checkout yesterday -> EXCLUDED)
      insertRes.run('B24-3', 'HMPAST001', pier101.id, 'confirmed', 'ABB', '2026-12-14', '2026-12-16', 2, 'Past', 'Guest', 2, 0, null);
      // 5. Cancelled PIER6 booking (EXCLUDED)
      insertRes.run('B24-4', 'HMCANCEL1', pier203.id, 'cancelled', 'ABB', '2026-12-25', '2026-12-27', 2, 'Cancel', 'Guest', 2, 0, null);
      // 6. Enquiry PIER6 booking (EXCLUDED)
      insertRes.run('B24-5', 'HMENQ0001', pier203.id, 'enquiry', 'ABB', '2026-12-25', '2026-12-27', 2, 'Enq', 'Guest', 2, 0, null);
      // 7. Confirmed Tokinoma booking (non-PIER6 -> EXCLUDED)
      insertRes.run('B24-6', 'HMTOKI001', tokinoma.id, 'confirmed', 'ABB', '2026-12-20', '2026-12-23', 3, 'Toki', 'Guest', 6, 0, null);

      const rowsBefore10 = buildPier6ResLookupRows(db, before10amMs);
      assert.deepEqual(rowsBefore10, [
        ['HMRJQBN8A3', 4],
        ['B24-DIRECT-99', 1],
        ['6249246943', 5],
      ]);

      const rowsAt10 = buildPier6ResLookupRows(db, at10amMs);
      assert.deepEqual(rowsAt10, [
        ['B24-DIRECT-99', 1],
        ['6249246943', 5],
      ]);

      // Verify strictly 2 columns (no PII)
      for (const row of rowsAt10) {
        assert.equal(row.length, 2);
        assert.equal(typeof row[0], 'string');
        assert.equal(typeof row[1], 'number');
      }

      // Verify writer receives exact rows cleanly
      let written: Array<[string, number]> = [];
      const res = await syncPier6ResLookupSheet(db, {
        nowMs: at10amMs,
        writer: async (r) => {
          written = r;
        },
      });
      assert.equal(res.synced, true);
      assert.equal(res.rowCount, 2);
      assert.deepEqual(written, rowsAt10);
    } finally {
      env.cleanup();
    }
  });
});
