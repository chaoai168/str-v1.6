import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { runProactiveAutoHeal } from '../src/lib/services/autoheal';
import { resetMirrorStateForTest, scheduleInstantMirrorUpdate } from '../src/lib/services/mirror';
import { updateSettings } from '../src/lib/services/settings';

function withTempDb(fn: () => Promise<void> | void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-pnl-fix-test-'));
  const dbPath = path.join(dir, 'str-unified-test-pnl.sqlite');
  const prev = process.env.STR_DB_PATH;
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  resetMirrorStateForTest();
  seedDatabase({ forceDemoData: false });
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      resetMirrorStateForTest();
      closeDbForTests();
      if (prev === undefined) delete process.env.STR_DB_PATH;
      else process.env.STR_DB_PATH = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('Auto-Heal uses net-of-commission, net-of-cleaning-fee mgmt_fee formula', async () => {
  await withTempDb(async () => {
    const db = getDb();
    const prop = db.prepare('SELECT id FROM properties WHERE active = 1 ORDER BY id LIMIT 1').get() as { id: number };
    assert.ok(prop);

    db.prepare(
      `INSERT INTO property_economics (property_id, clean_cost, mgmt_fee_pct, floor_40)
       VALUES (?, 15000, 15, 20000)
       ON CONFLICT(property_id) DO UPDATE SET clean_cost = 15000, mgmt_fee_pct = 15`
    ).run(prop.id);

    // Subtotal ¥120,000, guest cleaning fee ¥20,000, payout ¥100,000 (after OTA commission).
    // Canonical mgmt_fee = (100,000 - 20,000) * 15% = ¥12,000 (NOT subtotal 120,000 * 15% = ¥18,000!).
    // Margin = 100,000 - 15,000 - 12,000 = ¥73,000.
    const ins = db
      .prepare(
        `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, adults, children, subtotal, cleaning_fee, payout, act_clean, mgmt_fee, margin)
         VALUES ('B-HEAL-1', 'RES-HEAL-1', ?, 'confirmed', 'ABB', '2026-12-25', '2026-12-28', 3, 'Test', 'Guest', 2, 0, 120000, 20000, 100000, NULL, NULL, NULL)`
      )
      .run(prop.id);

    await runProactiveAutoHeal(db, 'owner@test.local', { syncBeds24: false, raiseBelowFloor: false });

    const row = db
      .prepare('SELECT act_clean, mgmt_fee, margin FROM reservations WHERE id = ?')
      .get(Number(ins.lastInsertRowid)) as { act_clean: number; mgmt_fee: number; margin: number };

    assert.equal(row.act_clean, 15000);
    assert.equal(row.mgmt_fee, 12000);
    assert.equal(row.margin, 73000);
  });
});

test('scheduleInstantMirrorUpdate recovers automatically from a stale in-flight lock', async () => {
  await withTempDb(async () => {
    const db = getDb();
    updateSettings(db, { sheet_mirror_enabled: true, sheet_mirror_instant: true }, 'owner@test.local');

    // Simulate a stuck in-flight lock from 5 minutes ago
    const g = globalThis as unknown as {
      __strSheetMirrorInFlight?: boolean;
      __strSheetMirrorStartedAtMs?: number;
    };
    g.__strSheetMirrorInFlight = true;
    g.__strSheetMirrorStartedAtMs = Date.now() - 5 * 60_000;

    let uploaded = false;
    scheduleInstantMirrorUpdate(db, {
      allowInTest: true,
      debounceMs: 10,
      minIntervalMs: 0,
      uploader: async () => {
        uploaded = true;
      },
      onAfterUpload: async () => {},
    });

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(uploaded, true);
    assert.equal(g.__strSheetMirrorInFlight, false);
  });
});
