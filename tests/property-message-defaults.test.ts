import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { ingestBeds24MessageBatch, runIncrementalSync } from '../src/lib/services/beds24';
import { consolidateCanonicalProperties } from '../src/lib/services/import-legacy';
import {
  getReservationDetail,
  listReservationsForUser,
  updateStageState,
} from '../src/lib/services/reservations';
import { processScheduledAutoSends } from '../src/lib/services/scheduler';
import {
  getDefaultRnrPropertyIds,
  readSettings,
  updatePropertyMessageDefaults,
  updateSettings,
} from '../src/lib/services/settings';
import { cleanArchiveCheck } from '../src/lib/services/staging';
import { TEMPLATE_KEYS, type TemplateKey, type UserSessionInfo } from '../src/lib/types';

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-msg-defaults-'));
  const dbPath = path.join(dir, 'str-unified-test-msg-defaults.sqlite');
  process.env.STR_DB_PATH = dbPath;
  process.env.BEDS24_REFRESH_TOKEN = 'test-refresh-token-1234567890';
  closeDbForTests();
  const db = getDb();
  seedDatabase({ forceDemoData: false });
  consolidateCanonicalProperties(db);
  db.prepare(`DELETE FROM reservations WHERE beds24_ref LIKE 'DEMO-%'`).run();

  const props = db
    .prepare(
      `SELECT id, code, name_en, region, beds24_property_id, beds24_room_id
       FROM properties WHERE active = 1 ORDER BY id ASC`
    )
    .all() as Array<{
    id: number;
    code: string;
    name_en: string;
    region: string;
    beds24_property_id: string | null;
    beds24_room_id: string | null;
  }>;

  const sapporoProp = props.find((p) => p.region === 'Sapporo')!;
  const otherProp = props.find((p) => p.region !== 'Sapporo')!;
  assert.ok(sapporoProp && otherProp, 'Expected both Sapporo and non-Sapporo properties');

  const owner: UserSessionInfo = {
    id: 1,
    email: 'owner@str.local',
    name: 'Owner',
    role: 'owner',
    uiLang: 'en',
    canPostPrices: true,
    allowedPropertyIds: props.map((p) => p.id),
  };

  return {
    db,
    props,
    sapporoProp,
    otherProp,
    owner,
    cleanup: () => {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      delete process.env.BEDS24_REFRESH_TOKEN;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function insertTestStay(
  db: ReturnType<typeof getDb>,
  opts: {
    ref: string;
    propertyId: number;
    ota?: 'ABB' | 'BKG';
    checkin?: string;
    checkout?: string;
    nights?: number;
    cleanStatus?: string;
    needsReply?: number;
    replyNotRequired?: number;
    receivedAt?: string;
  }
): number {
  const ins = db
    .prepare(
      `INSERT INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
         guest_first, guest_last, guest_lang, clean_status, needs_reply, reply_not_required, received_at
       ) VALUES (?, ?, ?, 'confirmed', ?, ?, ?, ?, 'Test', 'Guest', 'en', ?, ?, ?, ?)`
    )
    .run(
      opts.ref,
      `OTA-${opts.ref}`,
      opts.propertyId,
      opts.ota || 'ABB',
      opts.checkin || '2027-02-10',
      opts.checkout || '2027-02-14',
      opts.nights ?? 4,
      opts.cleanStatus || 'N_Send',
      opts.needsReply ?? 0,
      opts.replyNotRequired ?? 0,
      opts.receivedAt || new Date().toISOString()
    );
  const id = Number(ins.lastInsertRowid);
  db.prepare(
    `INSERT OR IGNORE INTO reservation_stages (reservation_id, stage_key, state)
     VALUES (?, 'R_Cfm', 'N_Send'), (?, 'ID_Chk', 'N_Send'), (?, 'ID_Remind', 'N_Send'),
            (?, 'ID_Ok', 'N_Send'), (?, 'Chk_In', 'N_Send'), (?, 'Arr_Chk', 'N_Send'),
            (?, 'Mid_Stay', 'N_Send'), (?, 'Chk_Out', 'N_Send'), (?, 'Review', 'N_Send')`
  ).run(id, id, id, id, id, id, id, id, id);
  return id;
}

describe('Per-property Settings -> Messages defaults (Skip & RNR)', () => {
  it('starts with all 14 properties defaulted to OFF (no behavioral change)', () => {
    const env = makeTempEnv();
    try {
      assert.equal(env.props.length, 14);
      const settings = readSettings(env.db);
      assert.deepEqual(settings.property_message_defaults, {});
      assert.equal(getDefaultRnrPropertyIds(env.db).size, 0);

      const stayId = insertTestStay(env.db, { ref: 'B24-OFF-1', propertyId: env.sapporoProp.id });
      const detail = getReservationDetail(env.db, env.owner, stayId);
      assert.ok(detail);
      assert.equal(detail.stages.find((s) => s.stage_key === 'R_Cfm')?.state, 'N_Send');
      assert.equal(detail.stages.find((s) => s.stage_key === 'Review')?.state, 'N_Send');
    } finally {
      env.cleanup();
    }
  });

  it('skips selected staged messages (including Review_ABB vs Review_BKG independently), respects manual overrides, and reverts cleanly', () => {
    const env = makeTempEnv();
    try {
      const abbStayId = insertTestStay(env.db, { ref: 'B24-ABB-1', propertyId: env.sapporoProp.id, ota: 'ABB' });
      const bkgStayId = insertTestStay(env.db, { ref: 'B24-BKG-1', propertyId: env.sapporoProp.id, ota: 'BKG' });
      const otherStayId = insertTestStay(env.db, { ref: 'B24-OTH-1', propertyId: env.otherProp.id, ota: 'ABB' });

      // Mark R_Cfm already sent on ABB stay to verify Y_Sent is preserved
      env.db
        .prepare(`UPDATE reservation_stages SET state = 'Y_Sent', sent_at = ? WHERE reservation_id = ? AND stage_key = 'R_Cfm'`)
        .run(new Date().toISOString(), abbStayId);

      // Enable Skip on R_Cfm, Chk_In, and Review_ABB (leave Review_BKG OFF) on sapporoProp only
      updatePropertyMessageDefaults(
        env.db,
        {
          [env.sapporoProp.code]: {
            skipStages: { R_Cfm: true, Chk_In: true, Review_ABB: true },
          },
        },
        env.owner.email
      );

      const abbDetail = getReservationDetail(env.db, env.owner, abbStayId)!;
      const bkgDetail = getReservationDetail(env.db, env.owner, bkgStayId)!;
      const otherDetail = getReservationDetail(env.db, env.owner, otherStayId)!;

      // Y_Sent is preserved, Chk_In & Review_ABB become Skip
      assert.equal(abbDetail.stages.find((s) => s.stage_key === 'R_Cfm')?.state, 'Y_Sent');
      assert.equal(abbDetail.stages.find((s) => s.stage_key === 'Chk_In')?.state, 'Skip');
      assert.equal(abbDetail.stages.find((s) => s.stage_key === 'Review')?.state, 'Skip');
      assert.equal(abbDetail.stages.find((s) => s.stage_key === 'Chk_Out')?.state, 'N_Send');

      // BKG stay gets R_Cfm & Chk_In skipped, while Review_BKG remains N_Send
      assert.equal(bkgDetail.stages.find((s) => s.stage_key === 'R_Cfm')?.state, 'Skip');
      assert.equal(bkgDetail.stages.find((s) => s.stage_key === 'Chk_In')?.state, 'Skip');
      assert.equal(bkgDetail.stages.find((s) => s.stage_key === 'Review')?.state, 'N_Send');

      // Other property is untouched
      assert.equal(otherDetail.stages.find((s) => s.stage_key === 'R_Cfm')?.state, 'N_Send');
      assert.equal(otherDetail.stages.find((s) => s.stage_key === 'Chk_In')?.state, 'N_Send');
      assert.equal(otherDetail.stages.find((s) => s.stage_key === 'Review')?.state, 'N_Send');

      // Manual user override back to N_Send is respected even while default Skip is ON
      updateStageState(env.db, env.owner, bkgStayId, 'Chk_In', 'N_Send');
      const bkgAfterOverride = getReservationDetail(env.db, env.owner, bkgStayId)!;
      assert.equal(bkgAfterOverride.stages.find((s) => s.stage_key === 'Chk_In')?.state, 'N_Send');

      // Toggling Chk_In OFF reverts untouched ABB stay back to N_Send immediately
      updatePropertyMessageDefaults(
        env.db,
        { [env.sapporoProp.code]: { skipStages: { Chk_In: false } } },
        env.owner.email
      );
      const abbReverted = getReservationDetail(env.db, env.owner, abbStayId)!;
      assert.equal(abbReverted.stages.find((s) => s.stage_key === 'Chk_In')?.state, 'N_Send');
      assert.equal(abbReverted.stages.find((s) => s.stage_key === 'Review')?.state, 'Skip');
    } finally {
      env.cleanup();
    }
  });

  it('blocks LIVE_AUTO scheduler sends and allows cleanArchiveCheck when all stages are skipped by default', async () => {
    const env = makeTempEnv();
    const originalFetch = global.fetch;
    let sendCalls = 0;
    try {
      updateSettings(env.db, { write_on: true, send_mode: 'LIVE_AUTO' }, env.owner.email);

      const now = Date.now();
      const isoDay = (offsetDays: number) => new Date(now + offsetDays * 86400_000).toISOString().slice(0, 10);
      const receivedAt = new Date(now - 60 * 60 * 1000).toISOString();
      const stayId = insertTestStay(env.db, {
        ref: 'B24-AUTO-1',
        propertyId: env.sapporoProp.id,
        ota: 'ABB',
        checkin: isoDay(-2),
        checkout: isoDay(2),
        nights: 4,
        receivedAt,
      });

      const allSkip: Partial<Record<TemplateKey, boolean>> = {};
      for (const k of TEMPLATE_KEYS) allSkip[k] = true;
      updatePropertyMessageDefaults(env.db, { [env.sapporoProp.code]: { skipStages: allSkip } }, env.owner.email);

      global.fetch = (async () => {
        sendCalls += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const attempted = await processScheduledAutoSends(env.db, now);
      assert.equal(attempted, 0);
      assert.equal(sendCalls, 0);

      // List view shows no action urgency / due stage for this stay
      const list = listReservationsForUser(env.db, env.owner, '');
      const item = list.find((r) => r.id === stayId);
      assert.ok(item);
      assert.notEqual(item.urgency_group, 'action');
      assert.equal(item.due_stage, null);

      // Past checkout + clean Done archives cleanly when all stages are skipped by default
      const pastStayId = insertTestStay(env.db, {
        ref: 'B24-PAST-1',
        propertyId: env.sapporoProp.id,
        ota: 'ABB',
        checkin: '2026-01-01',
        checkout: '2026-01-04',
        nights: 3,
        cleanStatus: 'Done',
        receivedAt: '2025-12-01T00:00:00.000Z',
      });
      const archived = cleanArchiveCheck(env.db, pastStayId, Date.parse('2026-01-10T00:00:00.000Z'));
      assert.equal(archived, true);
    } finally {
      global.fetch = originalFetch;
      env.cleanup();
    }
  });

  it('enables default RNR immediately on active stays, keeps RNR on incoming guest messages & new synced bookings, and reverses cleanly', async () => {
    const env = makeTempEnv();
    const originalFetch = global.fetch;
    try {
      const sapporoStayId = insertTestStay(env.db, {
        ref: 'B24-RNR-1',
        propertyId: env.sapporoProp.id,
        needsReply: 1,
        replyNotRequired: 0,
      });
      const otherStayId = insertTestStay(env.db, {
        ref: 'B24-RNR-2',
        propertyId: env.otherProp.id,
        needsReply: 1,
        replyNotRequired: 0,
      });

      // Seed an existing guest message on both stays
      env.db
        .prepare(
          `INSERT INTO messages (reservation_id, beds24_message_id, direction, source, body_original, sent_at)
           VALUES (?, 'm-init-1', 'guest', 'guest', 'Hello from Sapporo guest', '2026-12-20T01:00:00.000Z'),
                  (?, 'm-init-2', 'guest', 'guest', 'Hello from Furano guest', '2026-12-20T01:00:00.000Z')`
        )
        .run(sapporoStayId, otherStayId);

      // Turn defaultRnr ON for sapporoProp only
      const resOn = updatePropertyMessageDefaults(
        env.db,
        { [env.sapporoProp.code]: { defaultRnr: true } },
        env.owner.email
      );
      assert.equal(resOn.updatedReservations, 1);

      const sRow = env.db
        .prepare('SELECT reply_not_required, needs_reply FROM reservations WHERE id = ?')
        .get(sapporoStayId) as { reply_not_required: number; needs_reply: number };
      const oRow = env.db
        .prepare('SELECT reply_not_required, needs_reply FROM reservations WHERE id = ?')
        .get(otherStayId) as { reply_not_required: number; needs_reply: number };
      assert.deepEqual({ ...sRow }, { reply_not_required: 1, needs_reply: 0 });
      assert.deepEqual({ ...oRow }, { reply_not_required: 0, needs_reply: 1 });

      // Incoming guest message via Beds24 batch stays RNR=1 / needs_reply=0 on sapporoProp, yet is stored for reading
      const rnrIds = getDefaultRnrPropertyIds(env.db);
      const batch = ingestBeds24MessageBatch(
        env.db,
        [
          {
            id: 'm-new-guest-1',
            bookingId: 'B24-RNR-1',
            source: 'guest',
            message: 'Can we drop bags early?',
            time: new Date().toISOString(),
          },
        ],
        {
          nowIso: new Date().toISOString(),
          allowClearRnrOnRecentOnly: false,
          defaultRnrPropertyIds: rnrIds,
        }
      );
      assert.equal(batch.inserted, 1);

      const sRowAfterMsg = env.db
        .prepare('SELECT reply_not_required, needs_reply FROM reservations WHERE id = ?')
        .get(sapporoStayId) as { reply_not_required: number; needs_reply: number };
      assert.deepEqual({ ...sRowAfterMsg }, { reply_not_required: 1, needs_reply: 0 });

      const detail = getReservationDetail(env.db, env.owner, sapporoStayId)!;
      assert.ok(detail.messages.some((m) => m.body_original === 'Can we drop bags early?'));

      // New booking synced from Beds24 for sapporoProp starts as reply_not_required = 1
      global.fetch = (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/authentication/token')) {
          return new Response(JSON.stringify({ token: 'tok', expiresIn: 3600 }), { status: 200 });
        }
        if (url.includes('/bookings/messages')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.includes('/bookings')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 998877,
                  propertyId: Number(env.sapporoProp.beds24_property_id),
                  roomId: Number(env.sapporoProp.beds24_room_id),
                  status: 'confirmed',
                  arrival: '2027-03-10',
                  departure: '2027-03-13',
                  firstName: 'Yuki',
                  lastName: 'Sato',
                  channel: 'airbnb',
                  bookingTime: new Date().toISOString(),
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }) as typeof fetch;

      await runIncrementalSync(env.db);
      const newBooking = env.db
        .prepare(`SELECT reply_not_required, needs_reply FROM reservations WHERE beds24_ref = '998877'`)
        .get() as { reply_not_required: number; needs_reply: number } | undefined;
      assert.ok(newBooking);
      assert.deepEqual({ ...newBooking }, { reply_not_required: 1, needs_reply: 0 });

      // Turn defaultRnr OFF -> restores reply_not_required = 0 and needs_reply = 1 (since last msg is guest)
      updatePropertyMessageDefaults(
        env.db,
        { [env.sapporoProp.code]: { defaultRnr: false } },
        env.owner.email
      );
      const sRowRestored = env.db
        .prepare('SELECT reply_not_required, needs_reply FROM reservations WHERE id = ?')
        .get(sapporoStayId) as { reply_not_required: number; needs_reply: number };
      assert.deepEqual({ ...sRowRestored }, { reply_not_required: 0, needs_reply: 1 });
    } finally {
      global.fetch = originalFetch;
      env.cleanup();
    }
  });
});
