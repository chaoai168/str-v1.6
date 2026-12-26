import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { getCleaningSchedule } from '../src/lib/services/ops';
import type { UserSessionInfo } from '../src/lib/types';

const OWNER_USER: UserSessionInfo = {
  id: 1,
  email: 'owner@str.local',
  name: 'Owner',
  role: 'owner',
  uiLang: 'en',
  canPostPrices: true,
  allowedPropertyIds: [],
};

describe('Ops Cleaning Schedule — Cross-Month Dates & Remaining + Next Month', () => {
  it('formats cross-month dates with M/D, includes month in Tokinoma title, and deduplicates Remaining + Next Month', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-ops-schedule-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    process.env.STR_DB_PATH = dbPath;
    closeDbForTests();
    const db = getDb();
    seedDatabase({ forceDemoData: false });
    try {
      const tokinoma = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
      const shirakaba = db.prepare(`SELECT id FROM properties WHERE code = 'SHIRAKABA'`).get() as { id: number };

      // Use current JST month + next month dynamically so test never flakes on calendar rollover
      const nowJst = new Date(Date.now() + 9 * 3600_000);
      const y0 = nowJst.getUTCFullYear();
      const m0 = nowJst.getUTCMonth() + 1;
      const d1 = new Date(Date.UTC(y0, m0, 1)); // 1st of next month
      const y1 = d1.getUTCFullYear();
      const m1 = d1.getUTCMonth() + 1;
      const pad = (n: number) => String(n).padStart(2, '0');
      const ym0 = `${y0}-${pad(m0)}`;
      const ym1 = `${y1}-${pad(m1)}`;

      const insert = db.prepare(`
        INSERT INTO reservations (
          beds24_ref, reservation_no, property_id, status, ota,
          checkin, checkout, nights, guest_first, guest_last, adults, children
        ) VALUES (?, ?, ?, 'confirmed', 'ABB', ?, ?, ?, ?, '', 2, 0)
      `);

      // Same-month stay in current month
      insert.run('OPS-T1', 'HM-T1', tokinoma.id, `${ym0}-20`, `${ym0}-22`, 2, 'SameMonthTok');
      // Cross-month stay spanning current month -> next month
      insert.run('OPS-T2', 'HM-T2', tokinoma.id, `${ym0}-27`, `${ym1}-03`, 4, 'CrossMonthTok');
      // Next-month stay
      insert.run('OPS-T3', 'HM-T3', tokinoma.id, `${ym1}-05`, `${ym1}-07`, 2, 'NextMonthTok');
      // Cross-month Otaru stay
      insert.run('OPS-O1', 'HM-O1', shirakaba.id, `${ym0}-28`, `${ym1}-02`, 3, 'CrossMonthOtaru');

      const thisMonth = getCleaningSchedule(db, OWNER_USER, 'this');
      assert.equal(thisMonth.tokinoma.title, `Tokinoma  ${m0}月`);
      assert.equal(thisMonth.otaru.title, `小樽  ${m0}月`);
      assert.equal(thisMonth.tokinoma.combinedTitle, `Tokinoma  ${m0}月〜${m1}月`);
      assert.equal(thisMonth.otaru.combinedTitle, `小樽  ${m0}月〜${m1}月`);

      const tokSame = thisMonth.tokinoma.rows.find((r) => r.guestName === 'SameMonthTok');
      assert.ok(tokSame);
      assert.equal(tokSame.checkinDay, '20日');
      assert.equal(tokSame.checkoutDay, '22日');

      const tokCross = thisMonth.tokinoma.rows.find((r) => r.guestName === 'CrossMonthTok');
      assert.ok(tokCross);
      assert.equal(tokCross.checkinDay, '27日');
      assert.equal(tokCross.checkoutDay, `${m1}/3`);

      const otaruCross = thisMonth.otaru.rows.find((r) => r.guestName === 'CrossMonthOtaru');
      assert.ok(otaruCross);
      assert.equal(otaruCross.checkinDay, '28日');
      assert.equal(otaruCross.checkoutDay, `${m1}/2`);

      // Next month view shows previous-month check-in as M/D and in-month checkout as D日
      const nextMonth = getCleaningSchedule(db, OWNER_USER, 'next');
      const tokCrossNext = nextMonth.tokinoma.rows.find((r) => r.guestName === 'CrossMonthTok');
      assert.ok(tokCrossNext);
      assert.equal(tokCrossNext.checkinDay, `${m0}/27`);
      assert.equal(tokCrossNext.checkoutDay, '3日');

      // Combined Remaining + Next Month deduplicates cross-month stay (appears once) and uses M/D on every row
      const combinedMatches = thisMonth.tokinoma.combinedRows.filter((r) => r.guestName === 'CrossMonthTok');
      assert.equal(combinedMatches.length, 1);
      assert.equal(combinedMatches[0].checkinDay, `${m0}/27`);
      assert.equal(combinedMatches[0].checkoutDay, `${m1}/3`);

      const combinedNext = thisMonth.tokinoma.combinedRows.find((r) => r.guestName === 'NextMonthTok');
      assert.ok(combinedNext);
      assert.equal(combinedNext.checkinDay, `${m1}/5`);
      assert.equal(combinedNext.checkoutDay, `${m1}/7`);
    } finally {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
