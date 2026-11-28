import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { getDb } from '../src/lib/db';
import { computeBackfillMaxAgeDays } from '../src/lib/services/beds24';
import { computeGrossMarginPct, computeReservationRevenue } from '../src/lib/services/staging';
import {
  buildReservationTemplateVars,
  DEFAULT_ID_EMAIL,
  deletePropertyTemplateOverride,
  formatTemplateDisplayName,
  renderTemplateBody,
  unitShortSuffix,
  upsertTemplate,
} from '../src/lib/services/templates';
import type { PropertyRecord } from '../src/lib/types';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-fin-msg-test-'));
const dbFile = path.join(tmpDir, 'str-fin-msg.sqlite');
process.env.STR_DB_PATH = dbFile;

describe('Financial Preservation, Revenue Math, and Message Backfill', () => {
  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('computes Revenue = subtotal + cleaning_fee and Gross Margin % matching V1.3.4', () => {
    // Juliana Hill (B24 89234331): Subtotal 383,400 + Cleaning 29,000 = Revenue 412,400; GM 324,427 -> 79%
    const rev = computeReservationRevenue(383400, 29000, 353427);
    assert.equal(rev, 412400);
    assert.equal(computeGrossMarginPct(324427, rev), 79);

    // Falls back to payout when subtotal is null
    assert.equal(computeReservationRevenue(null, null, 150000), 150000);
    assert.equal(computeGrossMarginPct(null, rev), null);
  });

  it('calculates safe Beds24 message backfill maxAge within [30, 999] days', () => {
    const nowMs = Date.parse('2026-11-28T00:00:00Z');
    assert.equal(computeBackfillMaxAgeDays('2026-07-03T21:23:54+09:00', nowMs), 155);
    assert.equal(computeBackfillMaxAgeDays('2026-11-25T00:00:00Z', nowMs), 30);
    assert.equal(computeBackfillMaxAgeDays('2020-01-01T00:00:00Z', nowMs), 999);
    assert.equal(computeBackfillMaxAgeDays(null, nowMs), 180);
  });

  it('preserves stored non-zero commission, cleaning, and payout when Beds24 returns zeros', () => {
    const db = getDb();
    const p = db
      .prepare(
        `INSERT INTO properties (code, name_en, name_ja, region, checkin_time, checkout_time, variables_json)
         VALUES ('TOK_TEST', 'Tokinoma', '時の間', 'Furano', '15:00', '10:00', '{}')`
      )
      .run();
    const propId = Number(p.lastInsertRowid);

    db.prepare(
      `INSERT INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
         guest_first, guest_last, subtotal, cleaning_fee, commission, payout, act_clean, mgmt_fee, margin
       ) VALUES ('89234331', '5990613427', ?, 'confirmed', 'BKG', '2026-12-10', '2026-12-15', 5,
         'Juliana', 'Hill', 383400, 29000, 58973, 353427, 29000, 0, 324427)`
    ).run(propId);

    const guardedUpsert = db.prepare(
      `INSERT INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
         guest_first, guest_last, subtotal, cleaning_fee, commission, payout
       ) VALUES (?, ?, ?, 'confirmed', 'BKG', '2026-12-10', '2026-12-15', 5, 'Juliana', 'Hill', ?, ?, ?, ?)
       ON CONFLICT(beds24_ref) DO UPDATE SET
         subtotal = CASE
           WHEN excluded.subtotal IS NOT NULL AND (excluded.subtotal > 0 OR COALESCE(reservations.subtotal, 0) = 0)
             THEN excluded.subtotal
           ELSE reservations.subtotal
         END,
         cleaning_fee = CASE
           WHEN excluded.cleaning_fee IS NOT NULL AND (excluded.cleaning_fee > 0 OR COALESCE(reservations.cleaning_fee, 0) = 0)
             THEN excluded.cleaning_fee
           ELSE reservations.cleaning_fee
         END,
         commission = CASE
           WHEN excluded.commission IS NOT NULL AND (excluded.commission > 0 OR COALESCE(reservations.commission, 0) = 0)
             THEN excluded.commission
           ELSE reservations.commission
         END,
         payout = CASE
           WHEN excluded.payout IS NULL THEN reservations.payout
           WHEN (COALESCE(excluded.commission, 0) = 0 AND COALESCE(reservations.commission, 0) > 0)
             OR (COALESCE(excluded.cleaning_fee, 0) = 0 AND COALESCE(reservations.cleaning_fee, 0) > 0)
             THEN COALESCE(reservations.payout, excluded.payout)
           WHEN excluded.payout > 0 OR COALESCE(reservations.payout, 0) = 0
             THEN excluded.payout
           ELSE reservations.payout
         END`
    );

    // 1. Legacy Beds24 payload returns commission=0, cleaning=0, payout=383400 -> MUST NOT wipe stored values
    guardedUpsert.run('89234331', '5990613427', propId, 383400, 0, 0, 383400);
    const afterZero = db
      .prepare(`SELECT subtotal, cleaning_fee, commission, payout FROM reservations WHERE beds24_ref = '89234331'`)
      .get() as { subtotal: number; cleaning_fee: number; commission: number; payout: number };
    assert.deepEqual({ ...afterZero }, {
      subtotal: 383400,
      cleaning_fee: 29000,
      commission: 58973,
      payout: 353427,
    });

    // 2. Genuine updated non-zero payload -> MUST update cleanly
    guardedUpsert.run('89234331', '5990613427', propId, 400000, 29000, 61400, 367600);
    const afterReal = db
      .prepare(`SELECT subtotal, cleaning_fee, commission, payout FROM reservations WHERE beds24_ref = '89234331'`)
      .get() as { subtotal: number; cleaning_fee: number; commission: number; payout: number };
    assert.deepEqual({ ...afterReal }, {
      subtotal: 400000,
      cleaning_fee: 29000,
      commission: 61400,
      payout: 367600,
    });

    // 3. Backfill marker uses real settings.value_json column cleanly
    const stamp = '2026-11-28T00:00:00.000Z';
    db.prepare(
      `INSERT INTO settings (key, value_json, description, updated_by, updated_at)
       VALUES ('messages_backfill_done_at', ?, 'Backfill stamp', 'system', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(stamp), stamp);
    const row = db.prepare(`SELECT value_json FROM settings WHERE key = 'messages_backfill_done_at'`).get() as {
      value_json: string;
    };
    assert.equal(JSON.parse(row.value_json), stamp);
  });

  it('resolves {{id_email}} to default id@hokkaidoseasons.com and honors per-unit override', () => {
    const baseProp = {
      id: 13,
      code: 'TOKINOMA',
      name_en: 'Tokinoma',
      name_ja: '時の間',
      region: 'Furano',
      checkin_time: '15:00',
      checkout_time: '10:00',
      variables_json: '{}',
      active: 1,
      beds24_property_id: '339017',
      beds24_room_id: '700877',
      updated_at: '2026-11-28T00:00:00Z',
    } as unknown as PropertyRecord;
    const res = {
      guest_first: 'Juliana',
      guest_last: 'Hill',
      checkin: '2026-12-10',
      checkout: '2026-12-15',
      nights: 5,
      reservation_no: '5990613427',
      ota: 'BKG',
      adults: 5,
      children: 4,
    };

    const defaultVars = buildReservationTemplateVars(baseProp, res, 'en');
    assert.equal(defaultVars.id_email, DEFAULT_ID_EMAIL);
    const renderedDefault = renderTemplateBody('Send ID to {{id_email}}.', defaultVars);
    assert.equal(renderedDefault.rendered, 'Send ID to id@hokkaidoseasons.com.');
    assert.deepEqual(renderedDefault.unresolved, []);

    const overrideProp = { ...baseProp, variables_json: JSON.stringify({ id_email: 'custom@example.com' }) };
    const overrideVars = buildReservationTemplateVars(overrideProp, res, 'en');
    assert.equal(overrideVars.id_email, 'custom@example.com');
  });

  it('formats branched unit template display names as <Stage>_<UnitSuffix>', () => {
    assert.equal(unitShortSuffix('PIER6-103'), 'P103');
    assert.equal(unitShortSuffix('LARC201'), 'L201');
    assert.equal(unitShortSuffix('TOKINOMA'), 'TOK');
    assert.equal(formatTemplateDisplayName('ID_Chk', 'PIER6-103', false), 'ID_Chk');
    assert.equal(formatTemplateDisplayName('ID_Chk', 'PIER6-103', true), 'ID_Chk_P103');
    assert.equal(formatTemplateDisplayName('Chk_Out', 'LILAC', true), 'Chk_Out_LILAC');
  });

  it('removes a property template branch across all languages in one call', () => {
    const db = getDb();
    const prop = db.prepare(`SELECT id FROM properties WHERE code = 'TOK_TEST'`).get() as { id: number };
    for (const lang of ['en', 'ja', 'zh-TW', 'zh-CN'] as const) {
      upsertTemplate(
        db,
        { scope: 'property', propertyId: prop.id, templateKey: 'ID_Chk', language: lang, timingRule: 'Auto', body: `Branch ${lang}` },
        'owner@str.local'
      );
    }
    upsertTemplate(
      db,
      { scope: 'property', propertyId: prop.id, templateKey: 'Chk_Out', language: 'en', timingRule: 'Auto', body: 'Keep Chk_Out' },
      'owner@str.local'
    );

    const removed = deletePropertyTemplateOverride(db, prop.id, 'ID_Chk', 'all', 'owner@str.local');
    assert.equal(removed, true);

    const remainingIdChk = (
      db.prepare(`SELECT COUNT(*) AS c FROM templates WHERE scope = 'property' AND property_id = ? AND template_key = 'ID_Chk'`).get(prop.id) as { c: number }
    ).c;
    const remainingChkOut = (
      db.prepare(`SELECT COUNT(*) AS c FROM templates WHERE scope = 'property' AND property_id = ? AND template_key = 'Chk_Out'`).get(prop.id) as { c: number }
    ).c;
    assert.equal(remainingIdChk, 0);
    assert.equal(remainingChkOut, 1);
  });
});
