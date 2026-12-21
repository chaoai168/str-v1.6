import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { dispatchGuestMessage } from '../src/lib/services/beds24';
import { runSerializedForReservation } from '../src/lib/services/jobs';
import { executeSendMessage, verifyReservationSendLock } from '../src/lib/services/reservations';
import { processScheduledAutoSends } from '../src/lib/services/scheduler';
import { updateSettings } from '../src/lib/services/settings';
import type { UserSessionInfo } from '../src/lib/types';

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-send-safety-'));
  const dbPath = path.join(dir, 'str-unified-test-send-safety.sqlite');
  process.env.STR_DB_PATH = dbPath;
  process.env.BEDS24_REFRESH_TOKEN = 'test-refresh-token-1234567890';
  closeDbForTests();
  const db = getDb();
  seedDatabase({ forceDemoData: false });
  db.prepare(`DELETE FROM reservations WHERE beds24_ref LIKE 'DEMO-%'`).run();

  const prop = db.prepare('SELECT id, code FROM properties WHERE active = 1 ORDER BY id ASC LIMIT 1').get() as {
    id: number;
    code: string;
  };
  const owner: UserSessionInfo = {
    id: 1,
    email: 'owner@str.local',
    name: 'Owner',
    role: 'owner',
    uiLang: 'en',
    canPostPrices: true,
    allowedPropertyIds: [prop.id],
  };

  updateSettings(db, { write_on: true, send_mode: 'LIVE_MANUAL' }, owner.email);

  const resIns = db
    .prepare(
      `INSERT INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
         guest_first, guest_last, guest_lang, needs_reply, received_at
       ) VALUES ('B24-SAFE-1', 'OTA-SAFE-1', ?, 'confirmed', 'ABB', '2027-01-10', '2027-01-13', 3, 'Hana', 'Tanaka', 'en', 1, ?)`
    )
    .run(prop.id, new Date().toISOString());
  const reservationId = Number(resIns.lastInsertRowid);
  db.prepare(
    `INSERT OR IGNORE INTO reservation_stages (reservation_id, stage_key, state)
     VALUES (?, 'R_Cfm', 'N_Send'), (?, 'Chk_In', 'N_Send'), (?, 'Review', 'N_Send')`
  ).run(reservationId, reservationId, reservationId);

  return {
    db,
    prop,
    owner,
    reservationId,
    cleanup: () => {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      delete process.env.BEDS24_REFRESH_TOKEN;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-five-min-limit-remaining': '90' },
  });
}

describe('Guest Messaging Send Safety (Fix #2)', () => {
  it('runSerializedForReservation never leaks an UnhandledPromiseRejection when a task throws', async () => {
    let unhandled: unknown = null;
    const listener = (reason: unknown) => {
      unhandled = reason;
    };
    process.on('unhandledRejection', listener);
    try {
      await assert.rejects(
        () =>
          runSerializedForReservation(99991, async () => {
            throw new Error('simulated_send_failure');
          }),
        /simulated_send_failure/
      );
      // Wait a tick for Node's unhandledRejection hook to fire if anything leaked
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(unhandled, null);

      // Next task on the same reservation ID still runs cleanly
      const nextVal = await runSerializedForReservation(99991, async () => 'ok-after-error');
      assert.equal(nextVal, 'ok-after-error');
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('blocks [HOST TO CONFIRM: ...] AI placeholders before contacting Beds24', async () => {
    const env = makeTempEnv();
    try {
      const res = await dispatchGuestMessage(env.db, {
        beds24BookingId: 'B24-SAFE-1',
        body: 'Dear Hana,\n\nWe will check [HOST TO CONFIRM: baby chair availability] for you.',
        idempotencyKey: 'placeholder-guard-1',
      });
      assert.equal(res.status, 'failed');
      assert.match(res.detail, /HOST TO CONFIRM/i);
    } finally {
      env.cleanup();
    }
  });

  it('serializes concurrent double-sends and handles message-poll beds24_message_id collision without crashing', async () => {
    const env = makeTempEnv();
    const origFetch = globalThis.fetch;
    let beds24SendCalls = 0;
    try {
      const { db, owner, reservationId } = env;

      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) {
          return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        }
        if (url.includes('/bookings/messages')) {
          beds24SendCalls++;
          // Simulate brief network latency AND concurrent 3-min message poll inserting the exact beds24_message_id first
          await new Promise((r) => setTimeout(r, 40));
          db.prepare(
            `INSERT OR IGNORE INTO messages (beds24_message_id, reservation_id, direction, source, sent_at, body_original)
             VALUES ('B24-MSG-777', ?, 'host', 'beds24', ?, 'Welcome to Tokinoma!')`
          ).run(reservationId, new Date().toISOString());
          return jsonResponse([{ success: true, id: 'B24-MSG-777' }]);
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as typeof fetch;

      // Fire two concurrent sends with DIFFERENT idempotency keys & identical body
      const [r1, r2] = await Promise.allSettled([
        executeSendMessage(db, owner, {
          reservationId,
          body: 'Welcome to Tokinoma!',
          language: 'en',
          templateKey: 'R_Cfm',
          origin: 'template',
          idempotencyKey: 'concurrent-key-1',
        }),
        executeSendMessage(db, owner, {
          reservationId,
          body: 'Welcome to Tokinoma!',
          language: 'en',
          templateKey: 'R_Cfm',
          origin: 'template',
          idempotencyKey: 'concurrent-key-2',
        }),
      ]);

      // Exactly ONE hit Beds24; the second was cleanly rejected inside the lock
      assert.equal(beds24SendCalls, 1);
      assert.equal(r1.status, 'fulfilled');
      assert.equal(r1.value.job.status, 'completed');
      assert.equal(r2.status, 'rejected');
      assert.match(String(r2.reason), /already delivered/i);

      // Stage marked Y_Sent & needs_reply cleared cleanly despite message poll collision
      const stage = db
        .prepare(`SELECT state FROM reservation_stages WHERE reservation_id = ? AND stage_key = 'R_Cfm'`)
        .get(reservationId) as { state: string };
      assert.equal(stage.state, 'Y_Sent');
    } finally {
      globalThis.fetch = origFetch;
      env.cleanup();
    }
  });

  it('verifyReservationSendLock checks live Beds24, updates reservation_stages.state cleanly, and never falsely unlocks on old messages or API errors', async () => {
    const env = makeTempEnv();
    const origFetch = globalThis.fetch;
    try {
      const { db, owner, reservationId } = env;
      const nowIso = new Date().toISOString();
      const oldIso = new Date(Date.now() - 48 * 3_600_000).toISOString();

      // Seed an older identical message from 2 days ago (must NOT falsely confirm a new uncertain send)
      db.prepare(
        `INSERT INTO messages (beds24_message_id, reservation_id, direction, source, sent_at, body_original)
         VALUES ('B24-OLD-1', ?, 'host', 'beds24', ?, 'Thank you!')`
      ).run(reservationId, oldIso);

      // Seed an uncertain 'check' draft created just now for Review_ABB template
      db.prepare(
        `INSERT INTO drafts (reservation_id, template_key, origin, language, body, state, idempotency_key, updated_by, updated_at)
         VALUES (?, 'Review_ABB', 'template', 'en', 'Thank you!', 'check', 'check-key-1', ?, ?)`
      ).run(reservationId, owner.email, nowIso);

      // Case 1: Live Beds24 returns HTTP 500 -> MUST throw and preserve 'check' lock
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        return jsonResponse({ error: 'upstream error' }, 500);
      }) as typeof fetch;

      await assert.rejects(() => verifyReservationSendLock(db, owner, reservationId), /Could not verify delivery with live Beds24/);
      const stillLocked = db
        .prepare(`SELECT state FROM drafts WHERE reservation_id = ? AND idempotency_key = 'check-key-1'`)
        .get(reservationId) as { state: string };
      assert.equal(stillLocked.state, 'check');

      // Case 2: Live Beds24 returns ONLY the 2-day-old message -> MUST recognize new send was NOT delivered and unlock
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        return jsonResponse({
          data: [{ id: 'B24-OLD-1', bookingId: 'B24-SAFE-1', source: 'host', time: oldIso, message: 'Thank you!' }],
        });
      }) as typeof fetch;

      const notDelivered = await verifyReservationSendLock(db, owner, reservationId);
      assert.equal(notDelivered.verifiedDelivered, false);
      assert.equal(notDelivered.unlocked, true);

      // Case 3: Re-lock and have live Beds24 return a freshly delivered copy -> confirms delivered & updates Review stage cleanly
      db.prepare(`UPDATE drafts SET state = 'check', updated_at = ? WHERE idempotency_key = 'check-key-1'`).run(nowIso);
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        return jsonResponse({
          data: [{ id: 'B24-FRESH-2', bookingId: 'B24-SAFE-1', source: 'host', time: nowIso, message: 'Thank you!' }],
        });
      }) as typeof fetch;

      const delivered = await verifyReservationSendLock(db, owner, reservationId);
      assert.equal(delivered.verifiedDelivered, true);

      const stage = db
        .prepare(`SELECT state FROM reservation_stages WHERE reservation_id = ? AND stage_key = 'Review'`)
        .get(reservationId) as { state: string };
      assert.equal(stage.state, 'Y_Sent');
    } finally {
      globalThis.fetch = origFetch;
      env.cleanup();
    }
  });

  it('processScheduledAutoSends skips old stays and records Check lock on HTTP 500 so polling never loops retries', async () => {
    const env = makeTempEnv();
    const origFetch = globalThis.fetch;
    let sendCalls = 0;
    try {
      const { db, prop, owner, reservationId } = env;
      updateSettings(db, { write_on: true, send_mode: 'LIVE_AUTO' }, owner.email);

      const nowMs = Date.now();
      const thirtyMinAgoIso = new Date(nowMs - 30 * 60_000).toISOString();
      const futureCheckin = new Date(nowMs + 5 * 86_400_000).toISOString().slice(0, 10);
      const futureCheckout = new Date(nowMs + 8 * 86_400_000).toISOString().slice(0, 10);

      // Make reservationId eligible for R_Cfm (booked 30 min ago, no unanswered guest msg)
      db.prepare(
        `UPDATE reservations SET checkin = ?, checkout = ?, needs_reply = 0, received_at = ? WHERE id = ?`
      ).run(futureCheckin, futureCheckout, thirtyMinAgoIso, reservationId);

      // Seed an OLD unarchived booking from 20 days ago -> MUST be skipped by LIVE_AUTO
      const oldReceived = new Date(nowMs - 25 * 86_400_000).toISOString();
      const oldCheckin = new Date(nowMs - 20 * 86_400_000).toISOString().slice(0, 10);
      const oldCheckout = new Date(nowMs - 18 * 86_400_000).toISOString().slice(0, 10);
      const oldIns = db
        .prepare(
          `INSERT INTO reservations (
             beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
             guest_first, guest_last, guest_lang, needs_reply, received_at
           ) VALUES ('B24-OLD-STAY', 'OTA-OLD-STAY', ?, 'confirmed', 'ABB', ?, ?, 2, 'Past', 'Guest', 'en', 0, ?)`
        )
        .run(prop.id, oldCheckin, oldCheckout, oldReceived);
      db.prepare(`INSERT OR IGNORE INTO reservation_stages (reservation_id, stage_key, state) VALUES (?, 'R_Cfm', 'N_Send')`).run(
        Number(oldIns.lastInsertRowid)
      );

      // Ensure R_Cfm template has no unresolved placeholders
      db.prepare(
        `INSERT INTO templates (scope, property_id, template_key, language, timing_rule, body, version)
         VALUES ('global', NULL, 'R_Cfm', 'en', 'Auto', 'Hello {{guest_display_name}}, confirmed!', 2)
         ON CONFLICT(scope, COALESCE(property_id, 0), template_key, language) DO UPDATE SET body = excluded.body`
      ).run();

      // Simulate Beds24 HTTP 500 timeout/uncertain response on send
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/authentication/token')) return jsonResponse({ token: 'mock-access-token', expiresIn: 3600 });
        if (url.includes('/bookings/messages')) {
          sendCalls++;
          return jsonResponse({ error: 'gateway timeout' }, 502);
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as typeof fetch;

      // Cycle 1: attempts ONLY the active stay (skips old stay), records Check lock
      const attempt1 = await processScheduledAutoSends(db, nowMs);
      assert.equal(attempt1, 1);
      assert.equal(sendCalls, 1);

      const stageAfter1 = db
        .prepare(`SELECT state FROM reservation_stages WHERE reservation_id = ? AND stage_key = 'R_Cfm'`)
        .get(reservationId) as { state: string };
      assert.equal(stageAfter1.state, 'Check');

      // Cycle 2 (3 minutes later): MUST attempt 0 sends (no retry loop!)
      const attempt2 = await processScheduledAutoSends(db, nowMs + 3 * 60_000);
      assert.equal(attempt2, 0);
      assert.equal(sendCalls, 1);
    } finally {
      globalThis.fetch = origFetch;
      env.cleanup();
    }
  });
});
