import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { buildGuestReplyPrompt, buildMessageFrame } from '../src/lib/services/ai';
import { authenticateEmailPassword } from '../src/lib/services/auth';
import { listFaqsForProperty, upsertFaqTemplate } from '../src/lib/services/kb';
import { listHomeFeed } from '../src/lib/services/ops';
import { evaluateProactivePricingAlerts } from '../src/lib/services/proactive-pricing';
import { formatGuestDate } from '../src/lib/services/templates';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-v15-proactive-'));
  process.env.STR_DB_PATH = path.join(dir, 'str-unified-test-proactive.sqlite');
  closeDbForTests();
  const db = getDb();
  seedDatabase({ forceDemoData: false });
  const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;
  return {
    db,
    owner,
    cleanup: () => {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Human Dates, FAQ Fallback, Door-Code Guard & Proactive Home Pricing Alerts', () => {
  it('formats guest dates cleanly in all 4 languages instead of raw ISO', () => {
    assert.equal(formatGuestDate('2026-12-18', 'en'), '18 Dec 2026 (Fri)');
    assert.equal(formatGuestDate('2026-12-18', 'ja'), '2026年12月18日（金）');
    assert.equal(formatGuestDate('2026-12-18', 'zh-TW'), '2026年12月18日（週五）');
    assert.equal(formatGuestDate('2026-12-18', 'zh-CN'), '2026年12月18日（周五）');
  });

  it('shows Global EN FAQs in Inbox dropdown even for JA/ZH guests via graceful fallback', () => {
    const env = makeTempDb();
    try {
      const prop = env.db.prepare('SELECT id FROM properties WHERE active = 1 LIMIT 1').get() as { id: number };
      upsertFaqTemplate(
        env.db,
        {
          propertyId: null,
          faqKey: 'global_early_test',
          title: 'Early Chk-in - Will',
          language: 'en',
          body: 'We will check with our cleaning team.',
        },
        env.owner.email
      );

      const jaFaqs = listFaqsForProperty(env.db, env.owner, prop.id, 'ja', { includeGlobal: true });
      const found = jaFaqs.find((f) => f.faq_key === 'global_early_test');
      assert.ok(found, 'Global EN FAQ must appear in JA guest Inbox dropdown');
      assert.equal(found.title, 'Early Chk-in - Will (EN)');
    } finally {
      env.cleanup();
    }
  });

  it('redacts door code in AI Draft prompt when check-in is >1 day away unless host instructs', () => {
    const frame = buildMessageFrame('Sasada', 'Sasada', 'PIER6', 'ja');
    const farFuture = '2027-06-15';
    const promptEarly = buildGuestReplyPrompt(
      {
        propertyCode: 'PIER6-101',
        propertyName: 'PIER6',
        checkin: farFuture,
        checkout: '2027-06-18',
        status: 'confirmed',
        propertyVariables: { door_code: '1902', manual_url: 'https://example.com/manual' },
        guestFirst: 'Sasada',
        guestLast: 'Sasada',
        language: 'ja',
        thread: [],
        kbEntries: [],
        model: 'gemini-4-neon',
      },
      frame,
      frame
    );
    assert.ok(!promptEarly.includes('1902'), 'Door code must not be exposed >1 day before check-in');
    assert.ok(promptEarly.includes('https://example.com/manual'));

    const promptExplicit = buildGuestReplyPrompt(
      {
        propertyCode: 'PIER6-101',
        propertyName: 'PIER6',
        checkin: farFuture,
        checkout: '2027-06-18',
        status: 'confirmed',
        instruction: 'Send the door code now',
        propertyVariables: { door_code: '1902' },
        guestFirst: 'Sasada',
        guestLast: 'Sasada',
        language: 'ja',
        thread: [],
        kbEntries: [],
        model: 'gemini-4-neon',
      },
      frame,
      frame
    );
    assert.ok(promptExplicit.includes('1902'), 'Door code allowed when host explicitly instructs');
  });

  it('enforces 6-factor pricing: excludes booked dates, blocks last-min/orphan raises, and targets Jan-Mar peak upside', () => {
    const env = makeTempDb();
    try {
      const prop = env.db
        .prepare(`SELECT id, code FROM properties WHERE code = 'TOKINOMA'`)
        .get() as { id: number; code: string };
      env.db
        .prepare(
          `INSERT INTO property_economics (property_id, floor_40, clean_cost, base_guests, updated_at)
           VALUES (?, 20000, 15000, 6, datetime('now'))
           ON CONFLICT(property_id) DO UPDATE SET floor_40 = 20000, clean_cost = 15000, base_guests = 6`
        )
        .run(prop.id);

      const nowMs = Date.parse('2026-12-08T03:00:00.000Z'); // 2026-12-08 12:00 JST

      // Clear any pre-seeded reservations on Tokinoma so our exact scenario is deterministic
      env.db.prepare(`DELETE FROM reservations WHERE property_id = ?`).run(prop.id);

      // Seed confirmed bookings around Dec 22-23 orphan gap + Dec 27-Jan 03 (so Dec 30 is BOOKED even if rooms_avail=1)
      const insertRes = env.db.prepare(
        `INSERT INTO reservations (property_id, beds24_ref, reservation_no, ota, status, checkin, checkout, nights, guest_first, guest_last, adults, children, modified_at)
         VALUES (?, ?, ?, 'ABB', 'confirmed', ?, ?, ?, 'Test', 'Guest', 4, 0, datetime('now'))`
      );
      insertRes.run(prop.id, 'B24-1', 'RES-1', '2026-12-17', '2026-12-22', 5);
      insertRes.run(prop.id, 'B24-2', 'RES-2', '2026-12-24', '2026-12-27', 3);
      insertRes.run(prop.id, 'B24-3', 'RES-3', '2026-12-27', '2027-01-03', 7);

      const upsertRate = env.db.prepare(
        `INSERT INTO daily_rates (property_id, stay_date, b24_price, rooms_avail)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(property_id, stay_date) DO UPDATE SET b24_price = excluded.b24_price, rooms_avail = 1`
      );
      // 1. Floor breach on Dec 10 (open, 2d out)
      upsertRate.run(prop.id, '2026-12-10', 18000);
      // 2. Orphan gap Dec 22-23 (14-15d out, sandwiched between bookings) at 36000 -> should get 'gap' trim, NOT 'raise'
      upsertRate.run(prop.id, '2026-12-22', 36000);
      upsertRate.run(prop.id, '2026-12-23', 36000);
      // 3. Stale rooms_avail=1 on BOOKED Dec 30 -> must NEVER appear in any alert
      upsertRate.run(prop.id, '2026-12-30', 60000);

      // 4. Far-out Feb peak dates (P27 春節, 64-66d out) at 50000 with 3/4 comps booked & 2+ comps at 90000
      const febDates = ['2027-02-10', '2027-02-11', '2027-02-12'];
      for (const d of ['2026-12-10', '2026-12-22', '2026-12-23', '2026-12-30', ...febDates]) {
        if (febDates.includes(d)) upsertRate.run(prop.id, d, 50000);
        for (let slot = 1; slot <= 4; slot++) {
          env.db
            .prepare(
              `INSERT INTO comp_availability (property_id, slot, stay_date, available, checked_at)
               VALUES (?, ?, ?, ?, datetime('now'))
               ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET available = excluded.available`
            )
            .run(prop.id, slot, d, slot <= 3 ? 0 : 1);
          env.db
            .prepare(
              `INSERT INTO comp_quotes (property_id, slot, stay_date, night_rate, cleaning_fee, checked_at)
               VALUES (?, ?, ?, 90000, 15000, datetime('now'))
               ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET night_rate = 90000, cleaning_fee = 15000`
            )
            .run(prop.id, slot, d);
        }
      }

      const res = evaluateProactivePricingAlerts(env.db, nowMs);
      assert.ok(res.created >= 3, 'Expected floor breach, orphan gap trim, and Feb peak raise alerts');

      const feed = listHomeFeed(env.db, env.owner).filter((i) => i.eventType === 'pricing_recommendation');
      const floorCard = feed.find((i) => i.payload.pricingSignal === 'floor');
      const gapCard = feed.find((i) => i.payload.pricingSignal === 'gap');
      const raiseCard = feed.find((i) => i.payload.pricingSignal === 'raise');

      assert.ok(floorCard);
      assert.equal(floorCard.payload.pricingStartDate, '2026-12-10');
      assert.equal(floorCard.payload.pricingTargetPrice, 20000);

      assert.ok(gapCard, 'Orphan gap Dec 22-23 should get a gap discount tip, never a raise');
      assert.equal(gapCard.payload.pricingPeriod, '12/22–12/23');
      assert.ok((gapCard.payload.pricingTargetPrice || 0) < 36000 && (gapCard.payload.pricingTargetPrice || 0) >= 20000);

      assert.ok(raiseCard, 'Feb peak dates (64d out) should get a disciplined raise tip');
      assert.equal(raiseCard.payload.pricingPeriod, '02/10–02/12');
      assert.equal(raiseCard.payload.pricingStartDate, '2027-02-10');
      assert.ok(
        (raiseCard.payload.pricingTargetPrice || 0) > 50000 && (raiseCard.payload.pricingTargetPrice || 0) <= 62500,
        'Raise target must be disciplined (+10% to +25% max, never 2x-3x)'
      );

      // Verify booked Dec 30 never appeared in ANY card
      for (const card of feed) {
        assert.ok(!String(card.payload.pricingSummary || '').includes('12/30'), 'Booked 12/30 must never appear');
      }
    } finally {
      env.cleanup();
    }
  });
});
