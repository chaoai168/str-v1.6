import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { extractAiInstructionFromCompose } from '../src/lib/ai-instruction';
import { authenticateEmailPassword } from '../src/lib/services/auth';
import { getActiveFaqsForAi, upsertFaqTemplate } from '../src/lib/services/kb';
import { DEFAULT_SETTINGS } from '../src/lib/services/settings';
import {
  getReservationDetail,
  saveReservationDraft,
  setCleanStatus,
  updateStageState,
} from '../src/lib/services/reservations';
import { autoArchiveCompletedReservations, cleanArchiveCheck } from '../src/lib/services/staging';
import { STAGE_KEYS } from '../src/lib/types';

function createTempDb() {
  closeDbForTests();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-v15-archive-test-'));
  process.env.STR_DB_PATH = path.join(dir, 'test.sqlite');
  const db = getDb();
  seedDatabase();
  const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;
  return { db, owner, dir };
}

test('AI_Instr survives saving AI_Draft without being overwritten', () => {
  const { db, owner, dir } = createTempDb();
  try {
    const res = db
      .prepare(`SELECT id FROM reservations WHERE status = 'confirmed' LIMIT 1`)
      .get() as { id: number };
    assert.ok(res);

    saveReservationDraft(db, owner, res.id, {
      templateKey: 'AI_Instr',
      origin: 'manual',
      language: 'en',
      body: 'Offer early check-in at 14:00 free of charge.',
    });

    saveReservationDraft(db, owner, res.id, {
      templateKey: 'AI_Draft',
      origin: 'ai',
      language: 'en',
      body: 'Dear Guest, we are happy to offer early check-in at 14:00!',
    });

    const detail = getReservationDetail(db, owner, res.id)!;
    assert.equal(detail.lastAiInstruction, 'Offer early check-in at 14:00 free of charge.');
    assert.equal(detail.activeDraft?.template_key, 'AI_Draft');
    assert.equal(detail.lastAiDraft?.body, 'Dear Guest, we are happy to offer early check-in at 14:00!');
    assert.ok(detail.activeDraft?.body.includes('14:00'));

    // Manual Saved draft must NOT overwrite AI_Draft or AI_Instr
    saveReservationDraft(db, owner, res.id, {
      templateKey: 'Saved',
      origin: 'manual',
      language: 'en',
      body: 'Custom manual saved reply.',
    });
    const detailAfterManual = getReservationDetail(db, owner, res.id)!;
    assert.equal(detailAfterManual.lastAiInstruction, 'Offer early check-in at 14:00 free of charge.');
    assert.equal(detailAfterManual.lastAiDraft?.body, 'Dear Guest, we are happy to offer early check-in at 14:00!');
    assert.equal(detailAfterManual.activeDraft?.body, 'Custom manual saved reply.');

    // Strict per-reservation isolation: another reservation must NEVER inherit res.id's AI_Instr or AI_Draft
    const otherRes = db
      .prepare(`SELECT id FROM reservations WHERE id != ? LIMIT 1`)
      .get(res.id) as { id: number } | undefined;
    if (otherRes) {
      const otherDetail = getReservationDetail(db, owner, otherRes.id)!;
      assert.equal(otherDetail.lastAiInstruction, null, 'AI_Instr must NEVER leak across reservations');
      assert.equal(otherDetail.lastAiDraft, null, 'AI_Draft must NEVER leak across reservations');
    }
  } finally {
    closeDbForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extractAiInstructionFromCompose captures plain instructions in default Message mode without misreading framed drafts', () => {
  assert.equal(DEFAULT_SETTINGS.ai_model_fast, 'gemini-4-neon');
  assert.equal(DEFAULT_SETTINGS.ai_effort, 'medium');

  assert.equal(
    extractAiInstructionFromCompose('Yes we have a washer-dryer combo unit in the bathroom.', ''),
    'Yes we have a washer-dryer combo unit in the bathroom.'
  );
  assert.equal(
    extractAiInstructionFromCompose('/tell guest dryer is in laundry room', 'AI_Draft'),
    'tell guest dryer is in laundry room'
  );
  assert.equal(
    extractAiInstructionFromCompose('Confirm dryer available', 'AI_Instr'),
    'Confirm dryer available'
  );
  assert.equal(
    extractAiInstructionFromCompose('Dear Guest,\n\nThank you.\n\nWarm regards,\nThe Shirakaba Team', ''),
    undefined
  );
  assert.equal(
    extractAiInstructionFromCompose('Dear Guest,\n\nExisting AI draft', 'AI_Draft'),
    undefined
  );
  // Plain instruction typed while dropdown is still on AI_Draft / Saved / R_Cfm MUST be captured
  assert.equal(
    extractAiInstructionFromCompose('draft a reply to thank for contacting us and ask preferred time', 'AI_Draft'),
    'draft a reply to thank for contacting us and ask preferred time'
  );
  assert.equal(
    extractAiInstructionFromCompose('Offer 1pm early check-in free', 'Saved'),
    'Offer 1pm early check-in free'
  );
});

test('getActiveFaqsForAi merges Property + Global FAQs with property override and language priority', () => {
  const { db, owner, dir } = createTempDb();
  try {
    const prop = db.prepare(`SELECT id FROM properties LIMIT 1`).get() as { id: number };
    upsertFaqTemplate(
      db,
      {
        propertyId: null,
        faqKey: 'laundry_test',
        title: 'Laundry',
        language: 'en',
        body: 'Global laundry policy',
      },
      owner.email
    );
    upsertFaqTemplate(
      db,
      {
        propertyId: prop.id,
        faqKey: 'laundry_test',
        title: 'Laundry',
        language: 'en',
        body: 'Shirakaba has a washing machine only (no dryer).',
      },
      owner.email
    );
    upsertFaqTemplate(
      db,
      {
        propertyId: null,
        faqKey: 'luggage_global_test',
        title: 'Luggage',
        language: 'en',
        body: 'Luggage drop-off available from 11:00.',
      },
      owner.email
    );

    const faqs = getActiveFaqsForAi(db, prop.id, 'en');
    const laundry = faqs.find((f) => f.faq_key === 'laundry_test');
    const luggage = faqs.find((f) => f.faq_key === 'luggage_global_test');
    assert.ok(laundry);
    assert.equal(laundry.body, 'Shirakaba has a washing machine only (no dryer).');
    assert.ok(luggage);
    assert.equal(luggage.body, 'Luggage drop-off available from 11:00.');

    // Regression: saving zh-CN with a stale EN row id must NEVER overwrite the EN row
    const enRow = upsertFaqTemplate(
      db,
      { propertyId: null, faqKey: 'early_will_test', title: 'Early Chk-in - Will', language: 'en', body: 'Dear Alex, ready by 12:00.' },
      owner.email
    );
    const zhRow = upsertFaqTemplate(
      db,
      {
        id: enRow.id, // stale EN id from UI language switch
        propertyId: null,
        faqKey: 'early_will_test',
        title: 'Early Chk-in - Will',
        language: 'zh-CN',
        body: '亲爱的 Alex，12:00 准备就绪。',
      },
      owner.email
    );
    assert.notEqual(zhRow.id, enRow.id);
    const enAfter = db.prepare('SELECT body FROM faq_templates WHERE id = ?').get(enRow.id) as { body: string };
    assert.equal(enAfter.body, 'Dear Alex, ready by 12:00.');
  } finally {
    closeDbForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Auto-archive requires all 3 conditions: after checkout time, clean Done/Skip, and all stages Y_Sent/Skip', () => {
  const { db, owner, dir } = createTempDb();
  try {
    const prop = db.prepare(`SELECT id FROM properties LIMIT 1`).get() as { id: number };
    db.prepare(`UPDATE properties SET checkout_time = '10:00' WHERE id = ?`).run(prop.id);

    const ins = db
      .prepare(
        `INSERT INTO reservations (
           beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
           guest_first, guest_last, guest_lang, adults, children, clean_status, received_at, modified_at, synced_at
         ) VALUES (?, ?, ?, 'confirmed', 'ABB', '2026-11-28', '2026-11-30', 2, 'Taro', 'Yamada', 'en', 2, 0, 'Schd', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
      )
      .run('TEST-ARCHIVE-1', 'HM-ARCH-1', prop.id);
    const resId = Number(ins.lastInsertRowid);

    // Complete all stages except Review
    for (const k of STAGE_KEYS) {
      if (k === 'Review') continue;
      updateStageState(db, owner, resId, k, 'Y_Sent');
    }

    const beforeCheckoutMs = Date.parse('2026-11-30T09:59:00+09:00');
    const afterCheckoutMs = Date.parse('2026-11-30T10:01:00+09:00');

    // 1. Clean is still Schd -> must NOT archive even after checkout
    assert.equal(cleanArchiveCheck(db, resId, afterCheckoutMs), false);

    // 2. Clean = Done, but Review still pending -> must NOT archive
    setCleanStatus(db, owner, resId, 'Done');
    assert.equal(cleanArchiveCheck(db, resId, afterCheckoutMs), false);

    // 3. Complete Review, but BEFORE checkout time -> must NOT archive
    db.prepare(
      `INSERT INTO reservation_stages (reservation_id, stage_key, state, updated_at, updated_by)
       VALUES (?, 'Review', 'Y_Sent', '2026-11-30T00:00:00Z', 'owner@str.local')
       ON CONFLICT(reservation_id, stage_key) DO UPDATE SET state = 'Y_Sent'`
    ).run(resId);
    assert.equal(cleanArchiveCheck(db, resId, beforeCheckoutMs), false);

    // 4. All 3 conditions met AFTER checkout time -> archives immediately!
    const archivedCount = autoArchiveCompletedReservations(db, afterCheckoutMs);
    assert.ok(archivedCount >= 1);
    const row = db.prepare(`SELECT status FROM reservations WHERE id = ?`).get(resId) as { status: string };
    assert.equal(row.status, 'archived');

    // 5. Verify clean_status = 'Skip' also archives when all 3 conditions met
    const ins2 = db
      .prepare(
        `INSERT INTO reservations (
           beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
           guest_first, guest_last, guest_lang, adults, children, clean_status, received_at, modified_at, synced_at
         ) VALUES (?, ?, ?, 'confirmed', 'BKG', '2026-11-28', '2026-11-30', 2, 'Hanako', 'Sato', 'en', 2, 0, 'Skip', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
      )
      .run('TEST-ARCHIVE-2', 'BKG-ARCH-2', prop.id);
    const resId2 = Number(ins2.lastInsertRowid);
    for (const k of STAGE_KEYS) {
      db.prepare(
        `INSERT INTO reservation_stages (reservation_id, stage_key, state, updated_at, updated_by)
         VALUES (?, ?, 'Skip', '2026-11-30T00:00:00Z', 'owner@str.local')`
      ).run(resId2, k);
    }
    assert.equal(cleanArchiveCheck(db, resId2, afterCheckoutMs), true);
    const row2 = db.prepare(`SELECT status FROM reservations WHERE id = ?`).get(resId2) as { status: string };
    assert.equal(row2.status, 'archived');
  } finally {
    closeDbForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
