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

  it('surfaces proactive floor breach and high-demand raise recommendations on Home', () => {
    const env = makeTempDb();
    try {
      const prop = env.db
        .prepare(`SELECT id, code FROM properties WHERE code = 'TOKINOMA'`)
        .get() as { id: number; code: string };
      env.db
        .prepare(
          `INSERT INTO property_economics (property_id, floor_40, updated_at)
           VALUES (?, 20000, datetime('now'))
           ON CONFLICT(property_id) DO UPDATE SET floor_40 = 20000`
        )
        .run(prop.id);

      const nowMs = Date.parse('2026-12-08T03:00:00.000Z');
      const dates = ['2026-12-10', '2026-12-11', '2026-12-12'];
      for (const d of dates) {
        env.db
          .prepare(
            `INSERT INTO daily_rates (property_id, stay_date, b24_price, rooms_avail)
             VALUES (?, ?, ?, 1)
             ON CONFLICT(property_id, stay_date) DO UPDATE SET b24_price = excluded.b24_price, rooms_avail = 1`
          )
          .run(prop.id, d, d === '2026-12-10' ? 18000 : 30000);
        // 4/4 comps booked, median rate 50000
        for (let slot = 1; slot <= 4; slot++) {
          env.db
            .prepare(
              `INSERT INTO comp_availability (property_id, slot, stay_date, available, checked_at)
               VALUES (?, ?, ?, 0, datetime('now'))
               ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET available = 0`
            )
            .run(prop.id, slot, d);
          env.db
            .prepare(
              `INSERT INTO comp_quotes (property_id, slot, stay_date, night_rate, checked_at)
               VALUES (?, ?, ?, 50000, datetime('now'))
               ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET night_rate = 50000`
            )
            .run(prop.id, slot, d);
        }
      }

      const res = evaluateProactivePricingAlerts(env.db, nowMs);
      assert.ok(res.created >= 2, 'Expected both floor breach and raise opportunity alerts');

      const feed = listHomeFeed(env.db, env.owner);
      const floorCard = feed.find((i) => i.eventType === 'pricing_recommendation' && i.payload.pricingSignal === 'floor');
      const raiseCard = feed.find((i) => i.eventType === 'pricing_recommendation' && i.payload.pricingSignal === 'raise');
      assert.ok(floorCard);
      assert.equal(floorCard.payload.pricingGroupId, 'tokinoma');
      assert.equal(floorCard.payload.pricingStartDate, '2026-12-10');
      assert.equal(floorCard.payload.pricingTargetPrice, 20000);
      assert.ok(raiseCard);
      assert.equal(raiseCard.payload.pricingPeriod, '12/10–12/12');
      assert.equal(raiseCard.payload.pricingStartDate, '2026-12-10');
      assert.ok((raiseCard.payload.pricingTargetPrice || 0) > 30000);
    } finally {
      env.cleanup();
    }
  });
});
