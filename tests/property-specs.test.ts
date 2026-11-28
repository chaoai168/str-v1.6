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
    assert.equal(tok.bedrooms[0].floor, 'NA');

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
});
