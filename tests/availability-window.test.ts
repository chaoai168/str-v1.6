import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import {
  applyAvailabilityWindowForProperty,
  chunkDateRange,
  computeAvailabilityWindowPlan,
  maybeRunDailyAvailabilityWindows,
} from '../src/lib/services/availability-window';
import type { Beds24CalendarEntry } from '../src/lib/services/beds24';
import { readSettings, updatePropertyAvailabilityRules, updateSettings } from '../src/lib/services/settings';

function withTempDb(fn: () => Promise<void> | void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-avail-test-'));
  const dbPath = path.join(dir, 'str-unified-test-avail.sqlite');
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

test('computeAvailabilityWindowPlan covers full 730-day horizon without Day 366+ leaks', () => {
  // Initial apply (no prior run): closes Day 181..730, leaves Days 1..180 untouched
  const first = computeAvailabilityWindowPlan('2026-12-24', {
    windowDays: 180,
    lastAppliedDateJst: null,
  });
  assert.equal(first.lastOpenDate, '2027-06-21');
  assert.deepEqual(first.rollInDates, []);
  assert.deepEqual(first.closeRange, { from: '2027-06-22', to: '2028-12-23' });

  // Window > 365 days (400 days) still closes Day 401..730
  const longWin = computeAvailabilityWindowPlan('2026-12-24', {
    windowDays: 400,
    lastAppliedDateJst: null,
  });
  assert.deepEqual(longWin.closeRange, { from: '2028-01-28', to: '2028-12-23' });

  // Max window (730 days): no dates past 730 to close
  const maxWin = computeAvailabilityWindowPlan('2026-12-24', {
    windowDays: 730,
    lastAppliedDateJst: null,
  });
  assert.equal(maxWin.closeRange, null);

  // Chunking splits >365-day ranges cleanly
  const chunks = chunkDateRange('2027-06-22', '2028-12-23');
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].from, '2027-06-22');
  assert.equal(chunks[1].to, '2028-12-23');
});

test('applyAvailabilityWindowForProperty enforces Inventory=0 to Day 730 and safe roll-in pricing', async () => {
  await withTempDb(async () => {
    const db = getDb();
    const prop = db
      .prepare('SELECT id, code, beds24_room_id FROM properties WHERE active = 1 ORDER BY id LIMIT 1')
      .get() as { id: number; code: string; beds24_room_id: string | null };
    assert.ok(prop);
    if (!prop.beds24_room_id) {
      db.prepare('UPDATE properties SET beds24_room_id = ? WHERE id = ?').run('713304', prop.id);
    }

    // Cannot enable without roll-in price >= 1000
    assert.throws(
      () =>
        updatePropertyAvailabilityRules(
          db,
          { [prop.code]: { enabled: true, windowDays: 180, rollInPriceJpy: 0 } },
          'owner@test'
        ),
      /at least ¥1,000/
    );

    // Save valid rule with enabled = true
    updatePropertyAvailabilityRules(
      db,
      { [prop.code]: { enabled: true, windowDays: 180, rollInPriceJpy: 32000 } },
      'owner@test'
    );

    // Blocked when pricing_write_on is OFF
    await assert.rejects(
      () => applyAvailabilityWindowForProperty(db, prop.code, 'owner@test'),
      /Safe Preview/
    );

    // Enable pricing_write_on
    updateSettings(db, { pricing_write_on: true }, 'owner@test');

    const pushedCalls: Array<{ roomId: number; calendar: Beds24CalendarEntry[] }> = [];
    const mockPush = async (roomId: number, calendar: Beds24CalendarEntry[]) => {
      pushedCalls.push({ roomId, calendar });
    };

    // Day 1 (2026-12-24 00:10 JST = 2026-12-23T15:10:00Z): initial apply
    const day1Ms = Date.parse('2026-12-23T15:10:00Z');
    const res1 = await applyAvailabilityWindowForProperty(db, prop.code, 'owner@test', {
      pushCalendar: mockPush,
      fetchBookedDates: async () => new Set(),
      nowMs: day1Ms,
    });
    assert.equal(res1.appliedDateJst, '2026-12-24');
    assert.deepEqual(res1.openedDates, []);
    assert.deepEqual(res1.closedRange, { from: '2027-06-22', to: '2028-12-23' });
    assert.equal(pushedCalls.length, 1);
    assert.ok(pushedCalls[0].calendar.every((e) => e.numAvail === 0));

    // Day 2 (2026-12-25 00:02 JST): before 00:05 JST -> scheduler skips
    const tooEarlyMs = Date.parse('2026-12-24T15:02:00Z');
    const earlyRuns = await maybeRunDailyAvailabilityWindows(db, {
      pushCalendar: mockPush,
      fetchBookedDates: async () => new Set(),
      nowMs: tooEarlyMs,
    });
    assert.equal(earlyRuns.length, 0);

    // Day 2 (2026-12-25 00:06 JST): rolls in 2027-06-22 with numAvail=1 + price1=32000
    const day2Ms = Date.parse('2026-12-24T15:06:00Z');
    const runs2 = await maybeRunDailyAvailabilityWindows(db, {
      pushCalendar: mockPush,
      fetchBookedDates: async () => new Set(),
      nowMs: day2Ms,
    });
    assert.equal(runs2.length, 1);
    assert.deepEqual(runs2[0].openedDates, ['2027-06-22']);
    assert.deepEqual(runs2[0].closedRange, { from: '2027-06-23', to: '2028-12-24' });
    const day2Entries = pushedCalls[1].calendar;
    assert.deepEqual(day2Entries[0], {
      from: '2027-06-22',
      to: '2027-06-22',
      numAvail: 1,
      price1: 32000,
    });

    // Running again same JST day is a no-op
    const runs2Repeat = await maybeRunDailyAvailabilityWindows(db, {
      pushCalendar: mockPush,
      fetchBookedDates: async () => new Set(),
      nowMs: day2Ms + 600_000,
    });
    assert.equal(runs2Repeat.length, 0);

    // Day 3 (2026-12-26 00:10 JST): live Beds24 has a booking on 2027-06-23 -> must NOT set numAvail=1
    const day3Ms = Date.parse('2026-12-25T15:10:00Z');
    const runs3 = await maybeRunDailyAvailabilityWindows(db, {
      pushCalendar: mockPush,
      fetchBookedDates: async () => new Set(['2027-06-23']),
      nowMs: day3Ms,
    });
    assert.equal(runs3.length, 1);
    assert.deepEqual(runs3[0].openedDates, []);
    assert.deepEqual(runs3[0].skippedBookedDates, ['2027-06-23']);
    const day3Entries = pushedCalls[2].calendar;
    assert.ok(day3Entries.every((e) => e.numAvail === 0));

    // Verify persisted status on settings
    const saved = readSettings(db).property_availability_rules[prop.code];
    assert.equal(saved.lastAppliedDateJst, '2026-12-26');
    assert.equal(saved.lastError, null);
    assert.ok(saved.lastResult?.includes('Kept booked 2027-06-23'));
  });
});
