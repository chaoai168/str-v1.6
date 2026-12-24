import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { consolidateCanonicalProperties } from '../src/lib/services/import-legacy';
import { getPricingOverviewV2 } from '../src/lib/services/pricing-v2';
import type { UserSessionInfo } from '../src/lib/types';

const ownerUser: UserSessionInfo = {
  id: 1,
  email: 'owner@test.local',
  name: 'Owner',
  role: 'owner',
  uiLang: 'en',
  canPostPrices: true,
  allowedPropertyIds: [],
};

function withTempDb(fn: () => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-overview-test-'));
  const dbPath = path.join(dir, 'str-unified-test-overview.sqlite');
  const prev = process.env.STR_DB_PATH;
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  const db = getDb();
  seedDatabase({ forceDemoData: false });
  consolidateCanonicalProperties(db);
  try {
    fn();
  } finally {
    closeDbForTests();
    if (prev === undefined) delete process.env.STR_DB_PATH;
    else process.env.STR_DB_PATH = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('getPricingOverviewV2 returns 3 regional tables in exact pull-down order starting Furano', () => {
  withTempDb(() => {
    const db = getDb();
    const ov = getPricingOverviewV2(db, ownerUser);

    assert.deepEqual(
      ov.regions.map((r) => r.label),
      ['Furano', 'Otaru', 'Sapporo']
    );

    const furanoCodes = ov.regions[0].units.map((u) => u.code);
    const otaruCodes = ov.regions[1].units.map((u) => u.code);
    const sapporoCodes = ov.regions[2].units.map((u) => u.code);

    assert.deepEqual(furanoCodes, ['TOKINOMA']);
    assert.deepEqual(otaruCodes, ['SHIRAKABA', 'PIER6-103', 'PIER6-203', 'PIER6-101', 'PIER6-202']);
    assert.deepEqual(sapporoCodes, [
      'LAVENDER',
      'LILAC',
      'ODORI501',
      'ODORI601',
      'LARC203',
      'LARC201',
      'LARC303',
      'LARC202',
    ]);

    for (const reg of ov.regions) {
      assert.ok(reg.periods.length > 0);
      for (const u of reg.units) {
        assert.equal(u.periodMetrics.length, reg.periods.length);
        assert.ok(u.groupId.length > 0);
      }
    }

    // Scoped Sapporo manager sees ONLY Sapporo region
    const sapporoIds = ov.regions[2].units.map((u) => u.propertyId);
    const mgr: UserSessionInfo = {
      id: 2,
      email: 'sapporo@test.local',
      name: 'Sapporo Mgr',
      role: 'manager',
      uiLang: 'ja',
      canPostPrices: false,
      allowedPropertyIds: sapporoIds,
    };
    const scoped = getPricingOverviewV2(db, mgr);
    assert.deepEqual(
      scoped.regions.map((r) => r.label),
      ['Sapporo']
    );
    assert.equal(scoped.regions[0].units.length, 8);
  });
});
