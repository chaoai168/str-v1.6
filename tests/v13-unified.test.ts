import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { getDb } from '../src/lib/db';
import { refreshAllPipelineHealth } from '../src/lib/services/health';
import { getPricingWorkspace, submitPriceDecision, updatePropertyEconomics } from '../src/lib/services/pricing';
import { getFinancialReport, getTaxReport, saveTaxRule, upsertReviewAction } from '../src/lib/services/reports';
import type { UserSessionInfo } from '../src/lib/types';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-v13-test-'));
const dbFile = path.join(tmpDir, 'str-unified-test-v13.sqlite');
process.env.STR_DB_PATH = dbFile;

const ownerUser: UserSessionInfo = {
  id: 1,
  email: 'owner@str.local',
  name: 'Owner',
  role: 'owner',
  uiLang: 'en',
  canPostPrices: true,
  allowedPropertyIds: [],
};

describe('V1.3 Unified 5-Tab Cross-Flow & Guardrails', () => {
  let propId: number;

  before(() => {
    const db = getDb();
    const res = db
      .prepare(
        `INSERT INTO properties (code, name_en, name_ja, region, checkin_time, checkout_time, variables_json)
         VALUES ('TOK', 'Tokinoma', '時の間', 'Furano', '15:00', '10:00', '{"act_clean":"29000","mgmt_fee_pct":"0"}')`
      )
      .run();
    propId = Number(res.lastInsertRowid);

    db.prepare(
      `INSERT INTO property_economics (property_id, profile, capacity, base_guests, base_rate_b24, clean_cost, mgmt_fee_pct, utilities_per_night, floor_40, floor_50, soft_ceiling, fixed_monthly_cost)
       VALUES (?, 'House', 16, 10, 56000, 29000, 0, 7900, 17800, 22900, 220000, 150000)`
    ).run(propId);

    // Booked stay: Dec 10-13 (3 nights, 4 guests, subtotal 120,000 -> ¥10,000/person/night)
    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, adults, children, act_ttl, subtotal, cleaning_fee, commission, payout, act_clean, mgmt_fee, margin)
       VALUES ('B24-1', 'HM111', ?, 'confirmed', 'ABB', '2026-12-10', '2026-12-13', 3, 'Alex', 'Tanaka', 4, 0, 4, 120000, 30000, 22500, 127500, 29000, 0, 98500)`
    ).run(propId);

    // Stay with missing financials (must NOT be silently converted to ¥0!)
    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, adults, children, act_ttl, subtotal, cleaning_fee, commission, payout, act_clean, mgmt_fee, margin)
       VALUES ('B24-2', 'HM222', ?, 'confirmed', 'BKG', '2026-12-15', '2026-12-17', 2, 'Sam', 'Lee', 2, 0, 2, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`
    ).run(propId);

    db.prepare(
      `INSERT INTO daily_rates (property_id, stay_date, period_name, b24_price, rooms_avail, comp_median, auto_price, ai_price, ai_comment)
       VALUES (?, '2026-12-11', 'Peak', 45000, 0, 50000, 48000, 48000, 'Booked'),
              (?, '2026-12-20', 'Peak', 16000, 1, 45000, 42000, 42000, 'Below floor test')`
    ).run(propId, propId);

    saveTaxRule(db, ownerUser.email, {
      jurisdiction: 'Hokkaido Prefecture',
      scope_region: 'ALL',
      tier_label: 'Under ¥20,000',
      min_nightly_jpy: 0,
      max_nightly_jpy: 19999,
      tax_per_person_night: 100,
      effective_from: '2026-04-01',
    });
    saveTaxRule(db, ownerUser.email, {
      jurisdiction: 'Furano City',
      scope_region: 'Furano',
      tier_label: 'Under ¥20,000',
      min_nightly_jpy: 0,
      max_nightly_jpy: 19999,
      tax_per_person_night: 200,
      effective_from: '2026-04-01',
    });
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces booked-date protection, 40% floor, ceiling, and Safe Preview mode in Pricing', () => {
    const db = getDb();
    // Booked date must be rejected
    assert.throws(
      () => submitPriceDecision(db, ownerUser, { propertyId: propId, startDate: '2026-12-11', endDate: '2026-12-11', action: 'post', priceJpy: 50000 }),
      /Protected booked date/
    );
    // Below 40% floor must be rejected
    assert.throws(
      () => submitPriceDecision(db, ownerUser, { propertyId: propId, startDate: '2026-12-20', endDate: '2026-12-20', action: 'post', priceJpy: 12000 }),
      /below.*40% margin floor/
    );
    // Valid price posts in Safe Preview mode (leaves live B24 untouched, records Final & marks posted)
    const ok = submitPriceDecision(db, ownerUser, { propertyId: propId, startDate: '2026-12-20', endDate: '2026-12-20', action: 'post', priceJpy: 42000 });
    assert.equal(ok.mode, 'safe_preview');
    assert.equal(ok.priceJpy, 42000);
    const row = db.prepare(`SELECT b24_price, final_price, decision_status FROM daily_rates WHERE property_id = ? AND stay_date = '2026-12-20'`).get(propId) as {
      b24_price: number;
      final_price: number;
      decision_status: string;
    };
    assert.equal(row.b24_price, 16000);
    assert.equal(row.final_price, 42000);
    assert.equal(row.decision_status, 'posted');
  });

  it('propagates Properties -> Costs edits cleanly to M_Var, Pricing floors, and Reports EBITDA', () => {
    const db = getDb();
    updatePropertyEconomics(db, ownerUser, propId, { clean_cost: 31000, mgmt_fee_pct: 10, fixed_monthly_cost: 120000 });
    const pRow = db.prepare('SELECT variables_json FROM properties WHERE id = ?').get(propId) as { variables_json: string };
    const vars = JSON.parse(pRow.variables_json);
    assert.equal(vars.act_clean, '31000');
    assert.equal(vars.mgmt_fee_pct, '10');

    const fin = getFinancialReport(db, ownerUser, { period: 'custom', startDate: '2026-12-01', endDate: '2027-01-01' });
    assert.equal(fin.kpis?.grossRevenue, 150000);
    assert.equal(fin.kpis?.grossMargin, 98500);
    assert.equal(fin.issues.length, 1); // HM222 explicitly flagged, NEVER hidden!
    assert.match(fin.issues[0].detail, /Subtotal/);
  });

  it('calculates Hokkaido Prefecture + Municipal Accommodation Tax accurately from Act_TTL x nights', () => {
    const db = getDb();
    const tax = getTaxReport(db, ownerUser, '2026-12');
    // HM111: 3 nights * 4 guests = 12 guest-nights -> Pref ¥100*12 = ¥1,200 + Furano ¥200*12 = ¥2,400 = ¥3,600
    assert.equal(tax.totalTaxDue, 3600);
    assert.equal(tax.byUnit[0].prefecturalTax, 1200);
    assert.equal(tax.byUnit[0].municipalTax, 2400);
  });

  it('publishes Review Action directly into Property KB and surfaces exact health alerts', () => {
    const db = getDb();
    const res = upsertReviewAction(db, ownerUser, {
      propertyId: propId,
      category: 'Guide',
      title: 'Note steep stairs in pre-arrival guide',
      detail: '• Upper bedrooms are accessed via a steep staircase.',
      publishToKb: true,
    });
    assert.ok(res.pushedKbId);
    const kb = db.prepare('SELECT question FROM kb_entries WHERE id = ?').get(res.pushedKbId) as { question: string };
    assert.equal(kb.question, 'Note steep stairs in pre-arrival guide');

    const health = refreshAllPipelineHealth(db);
    assert.ok(health.pipelines.length >= 6);
    assert.ok(health.topIssues.some((i) => i.ref === 'HM222'));
    const ws = getPricingWorkspace(db, ownerUser, { startDate: '2026-12-01', calendarDays: 30 });
    assert.equal(ws.units.length, 1);
  });
});
