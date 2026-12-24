import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { buildMonthlyTaxSheetTab, getTaxReport } from '../src/lib/services/reports';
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

function withTempTaxDb(fn: () => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-tax-test-'));
  const dbPath = path.join(dir, 'str-unified-test-tax.sqlite');
  const prev = process.env.STR_DB_PATH;
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  seedDatabase({ forceDemoData: false });
  try {
    fn();
  } finally {
    closeDbForTests();
    if (prev === undefined) delete process.env.STR_DB_PATH;
    else process.env.STR_DB_PATH = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Hokkaido Accommodation Tax applies tiered rates, booked-guest fallback, and exact effective dates', () => {
  withTempTaxDb(() => {
    const db = getDb();
    db.prepare('DELETE FROM reservations').run();
    db.prepare('DELETE FROM tax_rules').run();

    // Ensure TOKINOMA exists in Furano
    let tok = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number } | undefined;
    if (!tok) {
      const res = db
        .prepare(
          `INSERT INTO properties (code, name_en, name_ja, region, active, checkin_time, checkout_time, variables_json)
           VALUES ('TOKINOMA', 'Tokinoma', '時の間', 'Furano', 1, '15:00', '10:00', '{}')`
        )
        .run();
      tok = { id: Number(res.lastInsertRowid) };
    }

    // Seed official April 1, 2026 Hokkaido Prefecture + Furano City tiered rules
    const insRule = db.prepare(
      `INSERT INTO tax_rules (jurisdiction, scope_region, tier_label, min_nightly_jpy, max_nightly_jpy, tax_per_person_night, effective_from, active)
       VALUES (?, ?, ?, ?, ?, ?, '2026-04-01', 1)`
    );
    insRule.run('Hokkaido Prefecture', 'ALL', 'Under ¥20,000', 0, 19999, 100);
    insRule.run('Hokkaido Prefecture', 'ALL', '¥20,000–¥49,999', 20000, 49999, 200);
    insRule.run('Hokkaido Prefecture', 'ALL', '¥50,000+', 50000, null, 500);
    insRule.run('Furano City', 'Furano', 'Under ¥20,000', 0, 19999, 200);
    insRule.run('Furano City', 'Furano', '¥20,000–¥49,999', 20000, 49999, 300);
    insRule.run('Furano City', 'Furano', '¥50,000+', 50000, null, 500);

    const insRes = db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, adults, children, act_ttl, subtotal)
       VALUES (?, ?, ?, 'confirmed', 'ABB', ?, ?, ?, 'Test', 'Guest', ?, ?, ?, ?)`
    );

    // 1) March 2026 stay (before 2026-04-01 effective date) -> MUST be ¥0 tax
    insRes.run('B-MAR', 'RES-MAR', tok.id, '2026-03-10', '2026-03-12', 2, 4, 0, 4, 240000);

    // 2) Boundary-crossing stay (Mar 31 -> Apr 2, 2 nights, 4 guests, ¥120,000 subtotal => ¥15,000/ppn)
    //    Mar 31 night = ¥0; Apr 1 night = 4 * (¥100 + ¥200) = ¥1,200
    insRes.run('B-CROSS', 'RES-CROSS', tok.id, '2026-03-31', '2026-04-02', 2, 4, 0, 4, 120000);

    // 3) Peak-rate stay in April 2026: 2 nights, 4 guests, ¥240,000 subtotal => ¥30,000/ppn
    //    8 guest-nights * (Pref ¥200 + Furano ¥300) = Pref ¥1,600 + City ¥2,400 = ¥4,000
    insRes.run('B-PEAK', 'RES-PEAK', tok.id, '2026-04-10', '2026-04-12', 2, 4, 0, 4, 240000);

    // 4) Unconfirmed Act_TTL (NULL) in April 2026: booked 3 adults + 1 child = 4 guests, 2 nights, ¥120,000 => ¥15,000/ppn
    //    Must fall back to 4 guests (NOT 0 on ledger, NOT 1 on byUnit): 8 guest-nights * (¥100 + ¥200) = ¥2,400
    insRes.run('B-NULLACT', 'RES-NULLACT', tok.id, '2026-04-20', '2026-04-22', 2, 3, 1, null, 120000);

    // Check March 2026: zero tax, zero April rules leaked
    const mar = getTaxReport(db, ownerUser, '2026-03');
    assert.equal(mar.rules.length, 0);
    assert.equal(mar.totalTaxDue, 0);
    assert.equal(mar.ledger?.summary.tokinoma.totalTax, 0);

    // Check April 2026:
    //   RES-CROSS (Apr 1): 4 gn -> City ¥800, Pref ¥400
    //   RES-PEAK (Apr 10-11): 8 gn -> City ¥2,400, Pref ¥1,600
    //   RES-NULLACT (Apr 20-21): 8 gn -> City ¥1,600, Pref ¥800
    //   Total: 20 gn, City ¥4,800, Pref ¥2,800, Total ¥7,600
    const apr = getTaxReport(db, ownerUser, '2026-04');
    assert.equal(apr.totalGuestNights, 20);
    assert.equal(apr.totalTaxDue, 7600);
    assert.equal(apr.ledger?.summary.tokinoma.guestNights, 20);
    assert.equal(apr.ledger?.summary.tokinoma.cityTax, 4800);
    assert.equal(apr.ledger?.summary.tokinoma.prefTax, 2800);
    assert.equal(apr.ledger?.summary.tokinoma.totalTax, 7600);

    // Verify daily ledger includes booked-guest fallback for RES-NULLACT on Apr 20 & 21
    const apr20 = apr.ledger?.days.find((d) => d.dateIso === '2026-04-20');
    const apr21 = apr.ledger?.days.find((d) => d.dateIso === '2026-04-21');
    assert.equal(apr20?.tokinoma, 4);
    assert.equal(apr21?.tokinoma, 4);

    // Verify Google Sheet export uses exact tiered cityTax & prefTax totals (not hardcoded 200/100)
    const sheet = buildMonthlyTaxSheetTab(db, ownerUser, '2026-04');
    assert.equal(sheet.values[4][0], '市税 (¥)');
    assert.equal(sheet.values[4][1], 4800);
    assert.equal(sheet.values[5][0], '道税 (¥)');
    assert.equal(sheet.values[5][1], 2800);
    assert.equal(sheet.values[6][1], '=B5+B6');
  });
});
