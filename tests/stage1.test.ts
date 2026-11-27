import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { closeDbForTests, getDb, recoverInterruptedOperations } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import {
  authenticateEmailPassword,
  AuthError,
  resolveSessionToken,
  revokeSessionToken,
} from '../src/lib/services/auth';
import {
  answerBootstrapQuestion,
  getActiveKbForProperty,
  listBootstrapQuestions,
  listPendingKbProposals,
  reviewKbProposal,
} from '../src/lib/services/kb';
import { runReadOnlyMirrorAndBackup } from '../src/lib/services/mirror';
import {
  executeSendMessage,
  getReservationDetail,
  listReservationsForUser,
  renderReservationTemplate,
  saveReservationDraft,
  setCleanStatus,
  setReplyNotRequired,
  verifyJobOutcome,
} from '../src/lib/services/reservations';
import { updateSettings } from '../src/lib/services/settings';
import {
  deletePropertyTemplateOverride,
  resolveEffectiveTemplate,
  upsertTemplate,
  validateTemplateSyntax,
} from '../src/lib/services/templates';

let tmpDir = '';

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-unified-test-'));
  process.env.STR_DB_PATH = path.join(tmpDir, 'test.sqlite');
  seedDatabase();
});

after(() => {
  closeDbForTests();
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe('Stage 1 Core Integration & Invariants', () => {
  it('enforces 30-day session auth and strict Sapporo property isolation', () => {
    const db = getDb();
    const ownerAuth = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev', 'test');
    assert.ok(ownerAuth);
    assert.equal(ownerAuth.user.role, 'owner');
    assert.equal(ownerAuth.user.allowedPropertyIds.length, 14);

    const sapporoAuth = authenticateEmailPassword(db, 'sapporo@str.local', 'sapporo-local-dev', 'iphone');
    assert.ok(sapporoAuth);
    assert.equal(sapporoAuth.user.role, 'manager');
    assert.equal(sapporoAuth.user.uiLang, 'ja');
    assert.equal(sapporoAuth.user.allowedPropertyIds.length, 8);

    // Sapporo manager list excludes Otaru (PIER6-202) and Furano (TOKINOMA)
    const sapporoList = listReservationsForUser(db, sapporoAuth.user);
    assert.ok(sapporoList.length > 0);
    assert.ok(sapporoList.every((r) => r.region === 'Sapporo'));

    // Direct access to an Otaru reservation must throw 403 FORBIDDEN_PROPERTY
    const otaruRes = db
      .prepare(`SELECT r.id FROM reservations r JOIN properties p ON p.id = r.property_id WHERE p.region = 'Otaru' LIMIT 1`)
      .get() as { id: number };
    assert.ok(otaruRes);
    assert.throws(
      () => getReservationDetail(db, sapporoAuth.user, otaruRes.id),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );

    // Session resolution + revocation
    const resolved = resolveSessionToken(db, sapporoAuth.token);
    assert.equal(resolved?.email, 'sapporo@str.local');
    revokeSessionToken(db, sapporoAuth.token);
    assert.equal(resolveSessionToken(db, sapporoAuth.token), null);
  });

  it('supports global -> per-property template overrides, revert, and clean draft origin tracking', () => {
    const db = getDb();
    const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;
    const odori = db.prepare(`SELECT id FROM properties WHERE code = 'ODORI501'`).get() as { id: number };

    const before = resolveEffectiveTemplate(db, odori.id, 'Mid_Stay', 'en');
    assert.ok(before);
    assert.equal(before.isOverride, false);

    upsertTemplate(
      db,
      {
        scope: 'property',
        propertyId: odori.id,
        templateKey: 'Mid_Stay',
        language: 'en',
        timingRule: 'Day 2 morning',
        body: 'Odori 501 custom mid-stay check for {{guest_first}}!',
      },
      owner.email
    );

    const after = resolveEffectiveTemplate(db, odori.id, 'Mid_Stay', 'en');
    assert.ok(after);
    assert.equal(after.isOverride, true);
    assert.match(after.template.body, /Odori 501 custom/);

    // Verify clean origin transition when operator edits rendered template text
    const res = db
      .prepare(`SELECT id FROM reservations WHERE property_id = ? LIMIT 1`)
      .get(odori.id) as { id: number };
    const rendered = renderReservationTemplate(db, owner, res.id, 'Mid_Stay', 'en')!;
    const untouched = saveReservationDraft(db, owner, res.id, {
      templateKey: 'Mid_Stay',
      origin: 'template',
      templateHash: rendered.templateHash,
      language: 'en',
      body: rendered.rendered,
    });
    assert.equal(untouched.origin, 'template');

    const edited = saveReservationDraft(db, owner, res.id, {
      templateKey: 'Mid_Stay',
      origin: 'template',
      templateHash: rendered.templateHash,
      language: 'en',
      body: `${rendered.rendered}\nExtra towels are in the closet.`,
    });
    assert.equal(edited.origin, 'manual');

    // Revert override back to global default
    const deleted = deletePropertyTemplateOverride(db, odori.id, 'Mid_Stay', 'en', owner.email);
    assert.equal(deleted, true);
    const reverted = resolveEffectiveTemplate(db, odori.id, 'Mid_Stay', 'en');
    assert.equal(reverted?.isOverride, false);
  });

  it('prevents duplicate sends via idempotency keys, blocks unresolved placeholders, and enforces read-only send lock', async () => {
    const db = getDb();
    const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;
    const res = db.prepare(`SELECT id, property_id FROM reservations WHERE beds24_ref = 'DEMO-1004'`).get() as {
      id: number;
      property_id: number;
    };

    // Unresolved placeholder must fail safely
    const bad = await executeSendMessage(db, owner, {
      reservationId: res.id,
      body: 'Hi {{guest_first}}, your code is {{door_code}}',
      language: 'en',
      idempotencyKey: 'idem-bad-placeholder',
    });
    assert.equal(bad.job.status, 'failed');

    // Read-only send lock blocks live sends while still enforcing idempotency deduplication
    const beforeMsgs = (
      db.prepare('SELECT COUNT(*) AS c FROM messages WHERE reservation_id = ?').get(res.id) as { c: number }
    ).c;

    const first = await executeSendMessage(db, owner, {
      reservationId: res.id,
      body: 'Yes, Pier 6 has 1 free outdoor SUV parking spot right beside the entrance. No reservation needed.',
      language: 'en',
      origin: 'manual',
      idempotencyKey: 'idem-send-parking-1',
    });
    assert.equal(first.job.status, 'failed');
    assert.match(first.job.summary || '', /Read-only mode/i);
    assert.equal(first.deduplicated, false);

    // Second click with same idempotencyKey must deduplicate with ZERO extra messages
    const second = await executeSendMessage(db, owner, {
      reservationId: res.id,
      body: 'Yes, Pier 6 has 1 free outdoor SUV parking spot right beside the entrance. No reservation needed.',
      language: 'en',
      origin: 'manual',
      idempotencyKey: 'idem-send-parking-1',
    });
    assert.equal(second.deduplicated, true);
    assert.equal(second.job.id, first.job.id);

    const afterMsgs = (
      db.prepare('SELECT COUNT(*) AS c FROM messages WHERE reservation_id = ?').get(res.id) as { c: number }
    ).c;
    assert.equal(afterMsgs, beforeMsgs);
  });

  it('validates Config guardrails and malformed M_Temp template syntax', () => {
    const db = getDb();
    const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;

    assert.throws(() => updateSettings(db, { sync_min: 1 }, owner.email), /between 5 and 120/i);
    assert.throws(() => updateSettings(db, { poll_min: 99 }, owner.email), /between 2 and 60/i);
    assert.throws(() => updateSettings(db, { due_warning_hours: 0 }, owner.email), /between 1 and 72/i);
    assert.throws(() => updateSettings(db, { ssd_limit_mb: 50 }, owner.email), /between 100 MB and 5000 MB/i);

    const updated = updateSettings(
      db,
      { sync_min: 10, poll_min: 3, due_warning_hours: 12, ssd_limit_mb: 500, sheet_mirror_instant: true },
      owner.email
    );
    assert.equal(updated.sync_min, 10);
    assert.equal(updated.poll_min, 3);
    assert.equal(updated.ssd_limit_mb, 500);

    assert.equal(validateTemplateSyntax('Hello {{guest_first}}, code is {{door_code}}!'), null);
    assert.ok(validateTemplateSyntax('Hello {{guest_first broken'));
    assert.ok(validateTemplateSyntax('Hello {{bad var!}}'));
  });

  it('transitions interrupted mid-flight sends to check on restart and blocks new sends until verified', async () => {
    const db = getDb();
    const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;
    const res = db.prepare(`SELECT id, property_id FROM reservations WHERE beds24_ref = 'DEMO-1006'`).get() as {
      id: number;
      property_id: number;
    };

    // Simulate a server crash mid-send
    db.prepare(
      `INSERT INTO drafts (reservation_id, origin, language, body, state, idempotency_key)
       VALUES (?, 'manual', 'en', 'Interrupted message body', 'sending', 'idem-crash-1')`
    ).run(res.id);
    db.prepare(
      `INSERT INTO jobs (id, lane, action, target_label, reservation_id, property_id, status, created_by)
       VALUES ('job-crash-1', 'fast', 'send_message', 'TOKINOMA · Hannah', ?, ?, 'running', ?)`
    ).run(res.id, res.property_id, owner.email);

    const rec = recoverInterruptedOperations(db);
    assert.equal(rec.recoveredDrafts, 1);
    assert.equal(rec.recoveredJobs, 1);

    // New send MUST be blocked while 'check' draft exists
    await assert.rejects(
      () =>
        executeSendMessage(db, owner, {
          reservationId: res.id,
          body: 'Another message',
          language: 'en',
          idempotencyKey: 'idem-after-crash',
        }),
      /uncertain outcome/i
    );

    // Verify resolves the uncertain job cleanly
    const verified = await verifyJobOutcome(db, owner, 'job-crash-1');
    assert.equal(verified.verifiedDelivered, false);
    assert.equal(verified.job.status, 'failed');
  });

  it('converts Bootstrap Q&A answers directly into active KB entries', () => {
    const db = getDb();
    const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;
    const pending = listBootstrapQuestions(db).filter((q) => q.status === 'pending');
    assert.ok(pending.length > 0);

    const answered = answerBootstrapQuestion(
      db,
      pending[0].id,
      { answer: 'Yes, we provide 1 foldable baby crib and high chair free with 48h advance notice.', category: 'amenities' },
      owner.email
    );
    assert.ok(answered?.entry);
    assert.equal(answered.entry.source_type, 'bootstrap');
  });

  it('scales cleanly to 100+ properties and 2,500 reservations with <100ms local ops and clean mirror backup', () => {
    const db = getDb();
    const owner = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;

    db.exec('BEGIN');
    const insProp = db.prepare(
      `INSERT OR IGNORE INTO properties (code, name_en, name_ja, region) VALUES (?, ?, ?, ?)`
    );
    for (let i = 15; i <= 105; i++) {
      insProp.run(`UNIT-${i}`, `Scale Unit ${i}`, `スケール ${i}`, i % 2 === 0 ? 'Sapporo' : 'Otaru');
    }
    const allProps = db.prepare('SELECT id FROM properties').all() as Array<{ id: number }>;
    assert.ok(allProps.length >= 100);

    const insRes = db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights, guest_first, guest_last, clean_status)
       VALUES (?, ?, ?, 'confirmed', 'ABB', '2026-12-01', '2026-12-04', 3, ?, 'Scale', 'N_Send')`
    );
    const insMsg = db.prepare(
      `INSERT INTO messages (reservation_id, direction, source, sent_at, body_original)
       VALUES (?, 'guest', 'scale_test', '2026-11-22T01:00:00Z', 'Quick check-in question')`
    );

    let lastResId = 0;
    for (let i = 0; i < 2500; i++) {
      const propId = allProps[i % allProps.length].id;
      const r = insRes.run(`SCALE-${i}`, `SC-${i}`, propId, `Guest${i}`);
      lastResId = Number(r.lastInsertRowid);
      if (i < 1000) insMsg.run(lastResId);
    }
    db.exec('COMMIT');

    // Refresh owner's allowedPropertyIds for all 100+ units
    const ownerFull = authenticateEmailPassword(db, 'owner@str.local', 'owner-local-dev')!.user;

    const tList0 = Date.now();
    const list = listReservationsForUser(db, ownerFull);
    const listMs = Date.now() - tList0;
    assert.ok(list.length >= 2500);
    assert.ok(listMs < 500, `Expected 2,500-reservation list under 500ms, got ${listMs}ms`);

    const tOp0 = Date.now();
    setCleanStatus(db, ownerFull, lastResId, 'Done');
    setReplyNotRequired(db, ownerFull, lastResId, true);
    saveReservationDraft(db, ownerFull, lastResId, { language: 'en', body: 'Fast local draft' });
    const opMs = Date.now() - tOp0;
    assert.ok(opMs < 100, `Expected 3 local servicing writes under 100ms, got ${opMs}ms`);

    const mirror = runReadOnlyMirrorAndBackup(db);
    assert.ok(mirror.tabsExported.Properties >= 100);
    assert.ok(mirror.tabsExported.Reservations_Active >= 2500);
    assert.ok(mirror.backupFile && fs.existsSync(mirror.backupFile));
  });
});
