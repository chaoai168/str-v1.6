import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { parseRequestedLocale } from '../src/lib/checkin-i18n';
import { AuthError } from '../src/lib/services/auth';
import { CheckinHttpError, exportStatutoryRegisterCsv } from '../src/lib/services/checkin';
import { markHomeFeedDone } from '../src/lib/services/ops';
import { submitPriceDecision, updatePropertyEconomics } from '../src/lib/services/pricing';
import { pushCalendarEditsV2 } from '../src/lib/services/pricing-v2';
import {
  getTaxReport,
  ingestDownloadedReviews,
  uploadMonthlyTaxTabToMirror,
  upsertReviewAction,
} from '../src/lib/services/reports';
import type { UserSessionInfo } from '../src/lib/types';

describe('Wave 2 RBAC, auto-heal, mobile i18n, and tax accuracy regressions', () => {
  let tmpDir: string;
  const origEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-wave2-test-'));
    process.env.STR_DB_PATH = path.join(tmpDir, 'test.sqlite');
    process.env.CHECKIN_PII_KEY = crypto.randomBytes(32).toString('hex');
    process.env.CHECKIN_TOKEN_SECRET = 'wave2-test-token-secret-at-least-32-chars-long';
    closeDbForTests();
    seedDatabase();
  });

  afterEach(() => {
    closeDbForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.env = { ...origEnv };
  });

  it('enforces manager price-lock and owner-only financial/tax writes', async () => {
    const db = getDb();
    const prop = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
    const lockedManager: UserSessionInfo = {
      id: 2,
      email: 'mgr@str.local',
      name: 'Manager',
      role: 'manager',
      uiLang: 'ja',
      canPostPrices: false,
      allowedPropertyIds: [prop.id],
    };

    assert.throws(
      () =>
        submitPriceDecision(db, lockedManager, {
          propertyId: prop.id,
          startDate: '2027-02-01',
          endDate: '2027-02-02',
          action: 'post',
          priceJpy: 30000,
        }),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );

    await assert.rejects(
      () =>
        pushCalendarEditsV2(db, lockedManager, [
          { propertyId: prop.id, date: '2027-02-01', priceJpy: 30000 },
        ]),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );

    assert.throws(
      () => updatePropertyEconomics(db, lockedManager, prop.id, { clean_cost: 5000 }),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );

    await assert.rejects(
      () => uploadMonthlyTaxTabToMirror(db, lockedManager, '2027-01'),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );
  });

  it('blocks cross-property tampering, global Home alert dismissal by manager, and cleaner CSV export', () => {
    const db = getDb();
    const props = db.prepare(`SELECT id, code FROM properties WHERE code IN ('TOKINOMA', 'SHIRAKABA')`).all() as Array<{
      id: number;
      code: string;
    }>;
    const tokId = props.find((p) => p.code === 'TOKINOMA')!.id;
    const shiraId = props.find((p) => p.code === 'SHIRAKABA')!.id;

    const owner: UserSessionInfo = {
      id: 1,
      email: 'owner@str.local',
      name: 'Owner',
      role: 'owner',
      uiLang: 'en',
      canPostPrices: true,
      allowedPropertyIds: [],
    };
    const tokManager: UserSessionInfo = {
      id: 2,
      email: 'tok@str.local',
      name: 'Tok Manager',
      role: 'manager',
      uiLang: 'ja',
      canPostPrices: false,
      allowedPropertyIds: [tokId],
    };

    // Owner creates a review action on Shirakaba; Tokinoma manager cannot overwrite it by ID
    const created = upsertReviewAction(db, owner, {
      propertyId: shiraId,
      title: 'Fix heater',
    });
    assert.throws(
      () =>
        upsertReviewAction(db, tokManager, {
          id: created.id,
          propertyId: tokId,
          title: 'Tampered',
        }),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );

    // Tokinoma manager cannot ingest reviews for Shirakaba
    assert.throws(
      () =>
        ingestDownloadedReviews(db, tokManager, [
          {
            propertyId: shiraId,
            ota: 'ABB',
            externalReviewId: 'ext-unauth-1',
            reviewDate: '2027-01-01',
            overallScore: 5,
            scoreScale: 5,
            comments: 'Nice',
          },
        ]),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );

    // Manager cannot dismiss global (property_id IS NULL) Home alert
    const alertIns = db
      .prepare(
        `INSERT INTO home_feed_items (event_type, dedup_key, property_id, payload_json, status, event_at)
         VALUES ('db_integrity_alert', 'w2-global-alert', NULL, '{}', 'open', datetime('now'))`
      )
      .run();
    assert.throws(() => markHomeFeedDone(db, tokManager, Number(alertIns.lastInsertRowid)), /Forbidden/);

    // Cleaner blocked at service layer on exportStatutoryRegisterCsv
    assert.throws(
      () => exportStatutoryRegisterCsv(db, { actorRole: 'cleaner' }),
      (err: unknown) => err instanceof CheckinHttpError && err.statusCode === 403
    );
  });

  it('parses iOS zh-Hant and zh-Hans browser locales without falling back to English', () => {
    assert.equal(parseRequestedLocale('zh-Hant-TW'), 'zh-TW');
    assert.equal(parseRequestedLocale('zh-Hant-HK'), 'zh-TW');
    assert.equal(parseRequestedLocale('zh-Hans-CN'), 'zh-CN');
    assert.equal(parseRequestedLocale('zh-Hans-SG'), 'zh-CN');
  });

  it('applies only the latest effective_from tax rule per jurisdiction/region so future rules never double-tax', () => {
    const db = getDb();
    const prop = db.prepare(`SELECT id FROM properties WHERE code = 'TOKINOMA'`).get() as { id: number };
    const owner: UserSessionInfo = {
      id: 1,
      email: 'owner@str.local',
      name: 'Owner',
      role: 'owner',
      uiLang: 'en',
      canPostPrices: true,
      allowedPropertyIds: [],
    };

    // Add a newer effective_from rule for Hokkaido Prefecture (ALL) starting 2027-01-01
    db.prepare(
      `INSERT INTO tax_rules (jurisdiction, scope_region, tier_label, min_nightly_jpy, max_nightly_jpy, tax_per_person_night, effective_from, active, note, updated_at)
       VALUES ('Hokkaido Prefecture', 'ALL', 'Flat 2027', 0, NULL, 300, '2027-01-01', 1, 'Test 2027 rate', datetime('now'))`
    ).run();

    db.prepare(
      `INSERT INTO reservations (beds24_ref, reservation_no, property_id, guest_first, guest_last, guest_lang, checkin, checkout, nights, ota, adults, children, status, subtotal)
       VALUES ('b24-tax', 'RES-TAX-W2', ?, 'Yuki', 'Mori', 'ja', '2027-01-05', '2027-01-06', 1, 'ABB', 2, 0, 'confirmed', 20000)`
    ).run(prop.id);

    const report = getTaxReport(db, owner, '2027-01');
    const tokRow = report.byUnit.find((r) => r.code === 'TOKINOMA');
    assert.ok(tokRow);
    // 2 guests x 1 night x ¥300 = ¥600 (NOT double-taxed with older 2026 rule!)
    assert.equal(tokRow.prefecturalTax, 600);
  });
});
