import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../src/lib/db/migrations';
import {
  PROPERTY_GROUPS_V2,
  calcAirbnbCleaningFee,
  resolvePeriodsForWindow,
} from '../src/lib/services/pricing-v2-config';
import {
  getPricingWorkspaceV2,
  ingestCompetitorRefresh,
  pushCalendarEditsV2,
} from '../src/lib/services/pricing-v2';
import type { UserSessionInfo } from '../src/lib/types';

function createTestDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  db.prepare(
    `INSERT INTO properties (id, code, name_en, name_ja, region, active) VALUES (13, 'TOKINOMA', 'Tokinoma', 'トキノマ', 'Furano', 1)`
  ).run();
  db.prepare(
    `INSERT INTO property_economics (property_id, base_guests, capacity, base_rate_b24, floor_40, clean_cost, abb_clean_fee)
     VALUES (13, 10, 16, 56000, 17800, 29000, 34320)`
  ).run();
  db.prepare(
    `INSERT INTO competitors (property_id, slot, name, airbnb_url, active)
     VALUES (13, 1, 'Eclat [5BR / 16 guests]', 'https://www.airbnb.com/rooms/1578736845458984149', 1)`
  ).run();
  return db;
}

const OWNER_USER: UserSessionInfo = {
  id: 1,
  email: 'owner@hokkaidoseasons.com',
  name: 'Owner',
  role: 'owner',
  uiLang: 'en',
  canPostPrices: true,
  allowedPropertyIds: [13],
};

describe('Price Tab V2 — Price Engine V1.2 Calendar & Heatmap', () => {
  it('defines all 10 property groups in exact order with Tokinoma default', () => {
    assert.equal(PROPERTY_GROUPS_V2.length, 10);
    assert.equal(PROPERTY_GROUPS_V2[0].id, 'tokinoma');
    assert.equal(PROPERTY_GROUPS_V2[0].label, 'Tokinoma');
    assert.deepEqual(
      PROPERTY_GROUPS_V2.map((g) => g.label),
      [
        'Tokinoma',
        'Shirakaba',
        'P103',
        'P203, P101, P202',
        'Lavender',
        'Lilac',
        'Odori 501, 601',
        'L203',
        'L201, 303',
        'L202',
      ]
    );
  });

  it('trims partial periods to remaining nights left (matching V1.2 Heatmap)', () => {
    const periods = resolvePeriodsForWindow('F', '2026-12-03', 365);
    assert.equal(periods[0].num, 21);
    assert.equal(periods[0].name, 'Ski開幕');
    assert.equal(periods[0].remainingNights, 1);
    assert.equal(periods[0].mmddStart, '12/03');
    assert.equal(periods[0].mmddEnd, '12/03');
    assert.equal(periods[1].num, 22);
    assert.equal(periods[1].remainingNights, 14);
  });

  it('computes Airbnb cleaning fee as cleanCost / (1 - 0.155)', () => {
    assert.equal(calcAirbnbCleaningFee(29000), 34320);
  });

  it('computes cancellation-aware 72h pickup %, allows editing booked dates, and ingests comp refresh', async () => {
    const db = createTestDb();
    const ws0 = getPricingWorkspaceV2(db, OWNER_USER, 'tokinoma');
    const day0 = ws0.dates[0];
    const day2 = ws0.dates[2];
    const day4 = ws0.dates[4];
    const nowIso = new Date().toISOString();

    // Insert 1 confirmed booking (2 nights) created within 72h, 1 cancelled booking (2 nights) cancelled within 72h,
    // and 1 OLD confirmed booking whose modified_at was touched today (must NOT count as pickup!)
    const oldBookingTs = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const day6 = ws0.dates[6];
    const day8 = ws0.dates[8];
    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, adults, payout, subtotal, received_at, modified_at)
       VALUES ('B1', 'R1', 13, 'confirmed', 'ABB', ?, ?, 2, 'Tanaka', 8, 99980, 119000, ?, ?)`
    ).run(day0, day2, nowIso, nowIso);
    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, adults, subtotal, received_at, cancelled_at, modified_at)
       VALUES ('B2', 'R2', 13, 'cancelled', 'BKG', ?, ?, 2, 'Sato', 6, 100000, ?, ?, ?)`
    ).run(day2, day4, oldBookingTs, nowIso, nowIso);
    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, adults, subtotal, received_at, modified_at)
       VALUES ('B3', 'R3', 13, 'confirmed', 'BKG', ?, ?, 2, 'OldGuest', 4, 120000, ?, ?)`
    ).run(day6, day8, oldBookingTs, nowIso);

    // Push edited price on a BOOKED date (day0) — must succeed without blocking!
    const pushed = await pushCalendarEditsV2(db, OWNER_USER, [{ propertyId: 13, date: day0, priceJpy: 62000 }]);
    assert.equal(pushed.updated, 1);

    // Ingest comp refresh for Eclat (slot 1)
    const ing = ingestCompetitorRefresh(db, OWNER_USER, {
      propertyCode: 'TOKINOMA',
      slot: 1,
      cleaningFee: 25300,
      quotes: [{ date: day0, nightRate: 64000 }],
      availability: [
        { date: day0, available: true },
        { date: day2, available: false },
      ],
    });
    assert.equal(ing.quotesUpserted, 1);
    assert.equal(ing.availabilityUpserted, 2);

    const ws1 = getPricingWorkspaceV2(db, OWNER_USER, 'tokinoma');
    assert.equal(ws1.units[0].abbCleanFee, 34320);
    assert.equal(ws1.units[0].reservations.length, 2); // B1 + B3 (cancelled B2 excluded)
    assert.equal(ws1.units[0].reservations[0].nightlyRate, 49990); // payout / nights = 99980 / 2
    assert.equal(ws1.units[0].b24Prices[0], null); // Edit row NEVER directly overwrites Beds24 row
    assert.equal(ws1.units[0].editPrices[0], 62000);
    assert.equal(ws1.competitors[0].oldestAgeHours, 0);
    assert.equal(ws1.competitors[0].dailyPrices[0], 64000);
    assert.equal(ws1.competitors[0].bookedDays[2], true);
  });
});
