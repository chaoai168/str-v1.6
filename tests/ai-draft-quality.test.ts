import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { runMigrations } from '../src/lib/db/migrations';
import { seedDatabase } from '../src/lib/db/seed';
import { parsePropertySpecsJson } from '../src/lib/property-specs';
import { buildGuestReplyPrompt, buildMessageFrame } from '../src/lib/services/ai';
import { getActiveKbForProperty } from '../src/lib/services/kb';

describe('AI Draft Owner Playbook, Context Grounding & Migration v17', () => {
  it('includes full reservation context, owner playbook, and redacts sensitive codes on enquiries', () => {
    const frame = buildMessageFrame('Kay', '', 'PIER6', 'en');
    const jaFrame = buildMessageFrame('Kay', '', 'PIER6', 'ja');

    const enquiryPrompt = buildGuestReplyPrompt(
      {
        propertyCode: 'PIER6-203',
        propertyName: 'PIER6',
        checkin: '2026-12-20',
        checkout: '2026-12-23',
        nights: 3,
        adults: 4,
        children: 2,
        status: 'enquiry',
        ota: 'ABB',
        checkinTime: '15:00',
        checkoutTime: '10:00',
        propertyVariables: {
          property_address: '2-8-4 Ironai, Otaru',
          door_code: '9988',
          lockbox_pin: '1234',
        },
        guestFirst: 'Kay',
        language: 'en',
        thread: [
          {
            id: 1,
            reservation_id: 1,
            beds24_message_id: null,
            direction: 'guest',
            source: 'beds24',
            body_original: 'Do you have free parking?',
            body_en: null,
            body_ja: null,
            source_lang: 'en',
            translation_status: 'none',
            sent_at: '2026-12-07T01:00:00Z',
          },
        ],
        kbEntries: [],
        faqs: [
          {
            faq_key: 'parking',
            title: 'Parking',
            body: 'Two free spaces in front of building.',
            property_id: 1,
          },
        ],
        model: 'gemini-4-neon',
        effort: 'medium',
      },
      frame,
      jaFrame
    );

    assert.ok(enquiryPrompt.includes('Status: enquiry | OTA: ABB'));
    assert.ok(enquiryPrompt.includes('4 adults + 2 children'));
    assert.ok(enquiryPrompt.includes('property_address: 2-8-4 Ironai, Otaru'));
    assert.ok(!enquiryPrompt.includes('9988'), 'door_code must be redacted on enquiries');
    assert.ok(!enquiryPrompt.includes('1234'), 'lockbox_pin must be redacted on enquiries');
    assert.ok(enquiryPrompt.includes('VERIFIED FAQS:'));
    assert.ok(enquiryPrompt.includes('GOLD-STANDARD OWNER STYLE EXAMPLES'));
    assert.ok(enquiryPrompt.includes('NEW enquiry'));

    // Follow-up thread switches opening rule cleanly
    const followUpPrompt = buildGuestReplyPrompt(
      {
        propertyCode: 'PIER6-203',
        propertyName: 'PIER6',
        checkin: '2026-12-20',
        checkout: '2026-12-23',
        status: 'confirmed',
        guestFirst: 'Kay',
        language: 'en',
        thread: [
          {
            id: 1,
            reservation_id: 1,
            beds24_message_id: null,
            direction: 'host',
            source: 'beds24',
            body_original: 'Dear Kay, ...',
            body_en: null,
            body_ja: null,
            source_lang: 'en',
            translation_status: 'none',
            sent_at: '2026-12-07T01:00:00Z',
          },
        ],
        kbEntries: [],
        model: 'gemini-4-neon',
      },
      frame,
      jaFrame
    );
    assert.ok(followUpPrompt.includes('ONGOING thread with prior host replies'));
  });

  it('backfills owner-verified Shirakaba, PIER6, and Tokinoma KB facts via Migration v17', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-v15-m17-'));
    process.env.STR_DB_PATH = path.join(dir, 'str-unified-test-m17.sqlite');
    closeDbForTests();
    try {
      const db = getDb();
      seedDatabase({ forceDemoData: false });
      // Simulate upgrading an existing v16 production DB to v17
      db.prepare('DELETE FROM _migrations WHERE version = 17').run();
      runMigrations(db);

      const shira = db.prepare(`SELECT id, region, specs_json FROM properties WHERE code = 'SHIRAKABA'`).get() as
        | { id: number; region: string; specs_json: string }
        | undefined;
      assert.ok(shira);
      assert.equal(parsePropertySpecsJson(shira.specs_json, 'SHIRAKABA').laundry, 'Washer only');

      const shiraKb = getActiveKbForProperty(db, shira.id, shira.region);
      assert.ok(
        shiraKb.some((e) => /no clothes dryer/i.test(e.answer_en) && /1F bedroom/i.test(e.answer_en)),
        'Shirakaba KB should include verified dryer and dining stool facts'
      );

      const tok = db.prepare(`SELECT id, region FROM properties WHERE code = 'TOKINOMA'`).get() as
        | { id: number; region: string }
        | undefined;
      assert.ok(tok);
      const tokKb = getActiveKbForProperty(db, tok.id, tok.region);
      assert.ok(
        tokKb.some((e) => /comfortably fits 2 cars/i.test(e.answer_en) && /snow shovel/i.test(e.answer_en)),
        'Tokinoma KB should include verified winter parking and snow shovel facts'
      );

      // Verify Migration v19 corrects all 5 Otaru units' actual clean_cost & retroactive reservation margins
      const oldAssumed: Array<[string, number]> = [
        ['SHIRAKABA', 30251],
        ['PIER6-101', 18370],
        ['PIER6-103', 14196],
        ['PIER6-202', 20365],
        ['PIER6-203', 17880],
      ];
      for (const [code, assumed] of oldAssumed) {
        const p = db.prepare('SELECT id FROM properties WHERE code = ?').get(code) as { id: number } | undefined;
        if (!p) continue;
        db.prepare(
          `INSERT INTO property_economics (property_id, clean_cost, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(property_id) DO UPDATE SET clean_cost = excluded.clean_cost`
        ).run(p.id, assumed);
      }
      db.prepare(
        `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_lang, payout, act_clean, mgmt_fee, margin)
         VALUES ('TEST-SHIRA-M19', 'TEST-SHIRA-M19', ?, 'confirmed', 'ABB', '2026-12-20', '2026-12-22', 2, 'Guest', 'en', 100000, 30251, 0, 69749)`
      ).run(shira.id);

      db.prepare('DELETE FROM _migrations WHERE version = 19').run();
      runMigrations(db);
      const otaruClean = db
        .prepare(
          `SELECT p.code, e.clean_cost
           FROM property_economics e
           JOIN properties p ON p.id = e.property_id
           WHERE p.code IN ('SHIRAKABA', 'PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203')`
        )
        .all() as Array<{ code: string; clean_cost: number }>;
      const byCode = Object.fromEntries(otaruClean.map((r) => [r.code, r.clean_cost]));
      assert.equal(byCode['SHIRAKABA'], 22000);
      assert.equal(byCode['PIER6-101'], 12000);
      assert.equal(byCode['PIER6-103'], 6600);
      assert.equal(byCode['PIER6-202'], 13000);
      assert.equal(byCode['PIER6-203'], 10500);

      const updatedRes = db
        .prepare(`SELECT act_clean, margin FROM reservations WHERE beds24_ref = 'TEST-SHIRA-M19'`)
        .get() as { act_clean: number; margin: number };
      assert.equal(updatedRes.act_clean, 22000);
      assert.equal(updatedRes.margin, 78000);
    } finally {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
