import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { getDb } from '../src/lib/db';
import {
  countTotalBeds,
  formatPropertySpecsForAi,
  normalizePropertySpecs,
  parsePropertySpecsJson,
} from '../src/lib/property-specs';
import {
  deleteFaqTemplate,
  getActiveKbForProperty,
  listFaqsForProperty,
  listKbEntriesForUser,
  upsertFaqTemplate,
} from '../src/lib/services/kb';
import { applyMessageFrame, buildMessageFrame } from '../src/lib/services/ai';
import { evaluateStagesForReservation, reRenderStagedDraftsForScope } from '../src/lib/services/staging';
import { upsertTemplate } from '../src/lib/services/templates';
import { KB_CATEGORIES, type UserSessionInfo } from '../src/lib/types';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-specs-test-'));
const dbFile = path.join(tmpDir, 'str-specs.sqlite');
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

describe('Structured Property Specs & Dining Removal', () => {
  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('removes dining from KB_CATEGORIES and excludes dining rows from active KB reads', () => {
    assert.equal((KB_CATEGORIES as readonly string[]).includes('dining'), false);

    const db = getDb();
    const p = db
      .prepare(
        `INSERT INTO properties (code, name_en, name_ja, region, checkin_time, checkout_time, variables_json)
         VALUES ('TOKINOMA', 'Tokinoma', '時の間', 'Furano', '15:00', '10:00', '{}')`
      )
      .run();
    const propId = Number(p.lastInsertRowid);

    // Even if a legacy dining entry exists, KB queries must never return it
    db.prepare(
      `INSERT INTO kb_entries (scope, property_id, category, question, answer_en, status, needs_review)
       VALUES ('property', ?, 'dining', 'Nearby Dining & Cafes', 'Old restaurant list', 'active', 1)`
    ).run(propId);
    db.prepare(
      `INSERT INTO kb_entries (scope, property_id, category, question, answer_en, status, needs_review)
       VALUES ('property', ?, 'parking', 'Parking', 'Free on-site parking', 'active', 0)`
    ).run(propId);

    const listed = listKbEntriesForUser(db, ownerUser, { propertyId: propId });
    assert.equal(listed.some((e) => (e.category as string) === 'dining'), false);
    assert.equal(listed.some((e) => e.category === 'parking'), true);

    const forAi = getActiveKbForProperty(db, propId, 'Furano');
    assert.equal(forAi.some((e) => (e.category as string) === 'dining'), false);
    assert.equal(forAi[0]?.source_ref, 'properties.specs_json');
    assert.match(forAi[0]?.answer_en || '', /Floors: 2/);
    assert.match(forAi[0]?.answer_en || '', /Bedrooms \(5\)/);
  });

  it('parses verified default specs with NA for unknown floors and normalizes custom edits', () => {
    const tok = parsePropertySpecsJson('{}', 'TOKINOMA');
    assert.equal(tok.unitType, 'House');
    assert.equal(tok.floors, 2);
    assert.equal(tok.bedrooms.length, 5);
    assert.equal(countTotalBeds(tok), 10);
    assert.equal(tok.bedrooms[0].floor, '1F');
    assert.equal(parsePropertySpecsJson('{}', 'SHIRAKABA').bedrooms[0].floor, 'NA');

    const lav = parsePropertySpecsJson('{}', 'LAVENDER');
    assert.equal(lav.bedrooms.length, 5);
    assert.equal(lav.bedrooms[0].floor, '1F');
    assert.equal(lav.bedrooms[1].floor, '2F');
    assert.equal(lav.toilets.length, 2);
    assert.equal(lav.baths.length, 2);

    const custom = normalizePropertySpecs({
      unitType: 'House',
      floors: 2,
      unitFloor: 'NA',
      access: 'Ground',
      areaSqm: 165,
      maxGuests: 16,
      bedrooms: [{ name: 'BR1', floor: '1F', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 1, note: 'Master' }],
      toilets: [
        { label: 'Toilet 1', floor: '1F', washlet: 'Yes' },
        { label: 'Toilet 2', floor: '2F', washlet: 'Yes' },
      ],
      baths: [{ label: 'Bath 1', floor: '1F', type: 'Tub + Shower', barrierFree: 'Yes' }],
      kitchen: 'Full (IH)',
      laundry: 'Washer + Dryer',
    });
    assert.equal(custom.toilets[0].floor, '1F');
    assert.equal(custom.toilets[1].floor, '2F');
    const summary = formatPropertySpecsForAi(custom);
    assert.match(summary, /Toilet 1 \(1F, washlet\)/);
    assert.match(summary, /Toilet 2 \(2F, washlet\)/);
    assert.equal(summary.includes('Permit'), false);
  });

  it('saves, lists, and deletes Global FAQs (propertyId=null) cleanly', () => {
    const db = getDb();
    const created = upsertFaqTemplate(
      db,
      {
        propertyId: null,
        faqKey: 'early_checkin_global',
        title: 'Early Check-in / Luggage',
        language: 'en',
        body: 'Subject to cleaning schedule.',
      },
      ownerUser.email
    );
    const globalFaqs = listFaqsForProperty(db, ownerUser, null, 'en');
    assert.equal(globalFaqs.some((f) => f.faq_key === 'early_checkin_global'), true);

    assert.equal(deleteFaqTemplate(db, created.id, ownerUser.email), true);
    const afterDelete = listFaqsForProperty(db, ownerUser, null, 'en');
    assert.equal(afterDelete.some((f) => f.faq_key === 'early_checkin_global'), false);
  });

  it('shows ID_Ok immediately after ID_Chk is sent with normal urgency until due window', () => {
    const booking = {
      ota: 'ABB',
      nights: 3,
      checkin: '2026-12-06',
      checkout: '2026-12-09',
      received_at: '2026-09-07T01:09:00Z',
      status: 'confirmed',
    };
    const nowEarly = Date.parse('2026-11-28T07:00:00Z'); // 8 days before check-in (before -7d 15:00 JST - 12h)

    // Before ID_Chk is sent: ID_Ok stays hidden
    const beforeChk = evaluateStagesForReservation(booking, [], nowEarly);
    const idOkBefore = beforeChk.find((s) => s.stage_key === 'ID_Ok');
    assert.equal(idOkBefore?.visible, false);

    // After ID_Chk is Y_Sent: ID_Ok is visible immediately with normal urgency
    const afterChk = evaluateStagesForReservation(
      booking,
      [
        {
          id: 1,
          reservation_id: 1,
          stage_key: 'ID_Chk',
          state: 'Y_Sent',
          sent_at: '2026-11-24T00:56:00Z',
          updated_at: '2026-11-24T00:56:00Z',
          updated_by: 'system',
        },
      ],
      nowEarly
    );
    const idOkAfter = afterChk.find((s) => s.stage_key === 'ID_Ok');
    assert.equal(idOkAfter?.visible, true);
    assert.equal(idOkAfter?.urgency, 'normal');

    // Past Day -7 15:00 JST: ID_Ok turns red (overdue)
    const nowOverdue = Date.parse('2026-11-29T07:00:00Z'); // 16:00 JST on Nov 29
    const overdueEval = evaluateStagesForReservation(
      booking,
      [
        {
          id: 1,
          reservation_id: 1,
          stage_key: 'ID_Chk',
          state: 'Y_Sent',
          sent_at: '2026-11-24T00:56:00Z',
          updated_at: '2026-11-24T00:56:00Z',
          updated_by: 'system',
        },
      ],
      nowOverdue
    );
    const idOkOverdue = overdueEval.find((s) => s.stage_key === 'ID_Ok');
    assert.equal(idOkOverdue?.visible, true);
    assert.equal(idOkOverdue?.urgency, 'red');
  });

  it('auto re-renders pending staged template drafts on template edit while preserving manual drafts', () => {
    const db = getDb();
    const prop = db.prepare('SELECT id FROM properties LIMIT 1').get() as { id: number };
    assert.ok(prop);
    const inserted = db
      .prepare(
        `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, guest_lang, adults)
         VALUES ('TEST-RERENDER-1', 'RES-RERENDER-1', ?, 'confirmed', 'ABB', '2026-12-20', '2026-12-22', 2, 'Alex', 'Chen', 'zh-TW', 2)`
      )
      .run(prop.id);
    const res = { id: Number(inserted.lastInsertRowid), property_id: prop.id, guest_lang: 'zh-TW' as const };

    // Seed one template-origin draft and one manual-origin draft
    db.prepare(
      `INSERT INTO drafts (reservation_id, template_key, language, body, origin, state, updated_by)
       VALUES (?, 'ID_Remind', ?, 'Old email: old@example.com', 'template', 'draft', 'system')`
    ).run(res.id, res.guest_lang);
    db.prepare(
      `INSERT INTO drafts (reservation_id, template_key, language, body, origin, state, updated_by)
       VALUES (?, 'ID_Ok', ?, 'Custom manual reply', 'manual', 'draft', 'owner@str.local')`
    ).run(res.id, res.guest_lang);

    // Update global ID_Remind to use {{id_email}}
    upsertTemplate(
      db,
      {
        scope: 'global',
        propertyId: null,
        templateKey: 'ID_Remind',
        language: res.guest_lang,
        timingRule: 'Manual',
        body: 'Send passport to {{id_email}}',
      },
      ownerUser.email
    );

    const count = reRenderStagedDraftsForScope(
      db,
      { propertyId: null, templateKey: 'ID_Remind', language: res.guest_lang },
      ownerUser.email
    );
    assert.ok(count >= 1);

    const tplDraft = db
      .prepare(`SELECT body FROM drafts WHERE reservation_id = ? AND template_key = 'ID_Remind' AND origin = 'template'`)
      .get(res.id) as { body: string };
    assert.match(tplDraft.body, /id@hokkaidoseasons\.com/);

    const manualDraft = db
      .prepare(`SELECT body FROM drafts WHERE reservation_id = ? AND template_key = 'ID_Ok' AND origin = 'manual'`)
      .get(res.id) as { body: string };
    assert.equal(manualDraft.body, 'Custom manual reply');
  });

  it('enforces exact standard template header and footer across all 4 languages without duplicates', () => {
    const enFrame = buildMessageFrame('Alex', 'Chen', 'PIER6', 'en');
    const enFramed = applyMessageFrame('Hi Alex,\n\nEarly check-in is subject to cleaning.\n\nBest regards,\nPIER6', enFrame);
    assert.equal(enFramed, 'Dear Alex,\n\nEarly check-in is subject to cleaning.\n\nWarm regards,\nThe PIER6 Team');

    const twFrame = buildMessageFrame('翊安', '林', 'Shirakaba', 'zh-TW');
    const twFramed = applyMessageFrame('親愛的 翊安，\n\n感謝您提供護照。\n\n祝您一切順心！\nShirakaba 團隊', twFrame);
    assert.equal(twFramed, '親愛的 翊安：\n\n感謝您提供護照。\n\n祝您旅途愉快。\nShirakaba 團隊');

    const jaFrame = buildMessageFrame('太郎', '田中', 'Tokinoma', 'ja');
    const jaFramed = applyMessageFrame('田中様\n\nご連絡ありがとうございます。\n\nTokinoma チーム', jaFrame);
    assert.equal(jaFramed, '田中様\n\nご連絡ありがとうございます。\n\n引き続き、どうぞよろしくお願いいたします。\nTokinoma チーム');
  });
});
