import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { assertOwner, AuthError } from '../src/lib/services/auth';
import { maybeRunDailyIntegrityCheck, readLastIntegrityCheck, runDatabaseIntegrityCheck } from '../src/lib/services/integrity';
import {
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
  resetLoginRateLimitStoreForTests,
} from '../src/lib/services/login-rate-limit';
import { readCompRunnerState } from '../src/lib/services/pricing-v2';
import type { UserSessionInfo } from '../src/lib/types';

function makeTempDb(): { cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-v15-relsec-'));
  const dbPath = path.join(dir, 'str-unified-test-relsec.sqlite');
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  getDb();
  seedDatabase({ forceDemoData: false });
  return {
    cleanup: () => {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('24/7 Reliability & Security Hardening', () => {
  it('returns single-process comp runner schedule and freshness map', () => {
    const env = makeTempDb();
    try {
      const db = getDb();
      const prop = db.prepare('SELECT id, code FROM properties WHERE active = 1 LIMIT 1').get() as {
        id: number;
        code: string;
      };
      const ts = '2026-12-05T01:00:00.000Z';
      db.prepare(
        `INSERT OR IGNORE INTO competitors (property_id, slot, name, active)
         VALUES (?, 1, 'Test Comp', 1)`
      ).run(prop.id);
      db.prepare(
        `INSERT INTO comp_availability (property_id, slot, stay_date, available, checked_at)
         VALUES (?, 1, '2026-12-20', 1, ?)
         ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET checked_at = excluded.checked_at`
      ).run(prop.id, ts);

      const state = readCompRunnerState(db);
      assert.ok(state.hours >= 1);
      assert.ok(typeof state.time === 'string' && state.time.includes(':'));
      assert.equal(state.freshness[`${prop.code}#1`], ts);
    } finally {
      env.cleanup();
    }
  });

  it('runs PRAGMA integrity_check, persists result, and reuses fresh daily check', () => {
    const env = makeTempDb();
    try {
      const db = getDb();
      const first = runDatabaseIntegrityCheck(db);
      assert.equal(first.ok, true);
      assert.equal(first.detail, 'ok');

      const stored = readLastIntegrityCheck(db);
      assert.ok(stored);
      assert.equal(stored.ok, true);
      assert.equal(stored.checkedAt, first.checkedAt);

      // Within 24h window, maybeRunDailyIntegrityCheck reuses the cached check
      const cached = maybeRunDailyIntegrityCheck(db, Date.parse(first.checkedAt) + 60_000);
      assert.equal(cached.checkedAt, first.checkedAt);
    } finally {
      env.cleanup();
    }
  });

  it('throttles repeated failed logins and resets on success or window expiry', () => {
    resetLoginRateLimitStoreForTests();
    const baseMs = Date.parse('2026-12-05T00:00:00.000Z');
    const ip = '203.0.113.10';
    const email = 'owner@hokkaidoseasons.com';

    for (let i = 0; i < 5; i++) {
      assert.equal(checkLoginRateLimit(ip, email, baseMs + i * 1000).allowed, true);
      recordLoginFailure(ip, email, baseMs + i * 1000);
    }

    const blocked = checkLoginRateLimit(ip, email, baseMs + 6000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec > 0);

    // Different email from same IP is not blocked yet (IP limit is 15)
    assert.equal(checkLoginRateLimit(ip, 'other@hokkaidoseasons.com', baseMs + 6000).allowed, true);

    // Window expiry unblocks
    assert.equal(checkLoginRateLimit(ip, email, baseMs + 16 * 60_000).allowed, true);

    // Clearing after success unblocks immediately
    recordLoginFailure(ip, email, baseMs + 16 * 60_000);
    clearLoginFailures(ip, email);
    assert.equal(checkLoginRateLimit(ip, email, baseMs + 16 * 60_000 + 1000).allowed, true);
  });

  it('blocks non-owner roles from owner-only health actions', () => {
    const manager: UserSessionInfo = {
      id: 2,
      email: 'manager@hokkaidoseasons.com',
      name: 'Manager',
      role: 'manager',
      uiLang: 'en',
      canPostPrices: false,
      allowedPropertyIds: [1],
    };
    assert.throws(() => assertOwner(manager), (err: unknown) => err instanceof AuthError && err.status === 403);
  });
});
