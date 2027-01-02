import type { DatabaseSync } from 'node:sqlite';
import { getDb, recordAudit } from '../db';
import type { MessageLang, PropertyRecord, ReservationStageRecord, StageKey } from '../types';
import { dispatchGuestMessage, isBeds24Configured, runIncrementalSync, syncMessagesOnly } from './beds24';
import { emitAppEvent } from './events';
import { runSerializedForReservation } from './jobs';
import { maybeRunDailyAvailabilityWindows } from './availability-window';
import { runCheckinRetentionAndCleanup } from './checkin';
import { maybeRunDailyIntegrityCheck } from './integrity';
import { maybeRunScheduledLocalBackup } from './mirror';
import { maybeSyncPier6ResLookup } from './pier6-lookup';
import { maybeRunProactivePricingAlerts } from './proactive-pricing';
import { processDueReservationReminders } from './reminders';
import { maybeSyncBeds24Reviews } from './reviews-sync';
import { getPropertyMessageDefault, readSettings } from './settings';
import { computeScheduledIso, STAGE_RULES } from './staging';
import { buildReservationTemplateVars, renderTemplateBody, resolveEffectiveTemplate } from './templates';

export interface SchedulerStatus {
  active: boolean;
  syncMin: number;
  pollMin: number;
  lastSyncAt: string | null;
  lastPollAt: string | null;
  lastAutoSendAt: string | null;
  lastError: string | null;
}

interface SchedulerState {
  initialized: boolean;
  syncTimer: ReturnType<typeof setInterval> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  syncRunning: boolean;
  pollRunning: boolean;
  syncMin: number;
  pollMin: number;
  lastSyncAt: string | null;
  lastPollAt: string | null;
  lastAutoSendAt: string | null;
  lastError: string | null;
}

const globalForScheduler = globalThis as unknown as {
  __strScheduler?: SchedulerState;
};

function getState(): SchedulerState {
  if (!globalForScheduler.__strScheduler) {
    globalForScheduler.__strScheduler = {
      initialized: false,
      syncTimer: null,
      pollTimer: null,
      syncRunning: false,
      pollRunning: false,
      syncMin: 10,
      pollMin: 3,
      lastSyncAt: null,
      lastPollAt: null,
      lastAutoSendAt: null,
      lastError: null,
    };
  }
  return globalForScheduler.__strScheduler;
}

function isTestEnv(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.STR_DB_PATH?.includes('str-unified-test-'));
}

const AUTO_SEND_MAX_OVERDUE_MS = 48 * 3_600_000;

/**
 * Scheduled Auto-Send processor (exact verified LIVE_AUTO rules):
 * - Runs ONLY when `write_on === true` AND `send_mode === 'LIVE_AUTO'`.
 * - Only processes `mode === 'auto'` stages (never ID_Ok, Mid_Stay, Review_ABB, or guest replies).
 * - Safety gates: active confirmed booking only (checkout >= yesterday JST, scheduled within last 48h),
 *   prerequisite stage sent, stopIf not sent, no pending unanswered guest message,
 *   no active 'check'/'sending' lock, zero unresolved {{...}} placeholders, serialized per reservation.
 * - On uncertain ('check') delivery: records stage='Check' + draft='check' so polling NEVER loops retries.
 */
export async function processScheduledAutoSends(db: DatabaseSync, nowMs = Date.now()): Promise<number> {
  const settings = readSettings(db);
  if (!settings.write_on || settings.send_mode !== 'LIVE_AUTO') return 0;

  // Only consider active/recent stays (never blast old historical bookings if LIVE_AUTO is enabled)
  const yesterdayJst = new Date(nowMs + 9 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);

  const bookings = db
    .prepare(
      `SELECT r.*
       FROM reservations r
       WHERE r.status = 'confirmed'
         AND r.checkout >= ?
         AND (r.needs_reply = 0 OR r.reply_not_required = 1)`
    )
    .all(yesterdayJst) as Array<{
    id: number;
    beds24_ref: string;
    reservation_no: string;
    property_id: number;
    status: string;
    ota: string;
    checkin: string;
    checkout: string;
    nights: number;
    guest_first: string;
    guest_last: string;
    guest_lang: MessageLang;
    adults: number;
    children: number;
    act_ttl: number | null;
    received_at: string | null;
    modified_at: string | null;
  }>;

  let attempted = 0;
  for (const b of bookings) {
    const ota = String(b.ota || '').toUpperCase();
    const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(b.property_id) as unknown as PropertyRecord;
    if (!prop) continue;
    const defaultSkip = getPropertyMessageDefault(settings, prop.code).skipStages;

    const stages = db
      .prepare('SELECT * FROM reservation_stages WHERE reservation_id = ?')
      .all(b.id) as unknown as ReservationStageRecord[];
    const byStage = new Map(stages.map((s) => [s.stage_key, s]));
    const isSent = (k: StageKey) => byStage.get(k)?.state === 'Y_Sent';

    for (const rule of STAGE_RULES) {
      if (rule.mode !== 'auto') continue;
      if (rule.ota !== '*' && rule.ota !== ota) continue;
      if (b.nights < rule.minNights) continue;
      if (rule.stopIf && isSent(rule.stopIf as StageKey)) continue;
      if (rule.needs && !isSent(rule.needs as StageKey)) continue;

      const cur = byStage.get(rule.stageKey);
      const state = cur?.state || 'N_Send';
      const isManualOverride = Boolean(
        cur?.updated_by && !['system', 'legacy_import', 'auto-scheduler'].includes(cur.updated_by)
      );
      if (defaultSkip[rule.key] && state === 'N_Send' && !isManualOverride) continue;
      if (!['N_Send', 'Draft', 'Queued'].includes(state)) continue;

      const scheduledMs = Date.parse(computeScheduledIso(rule, b));
      if (!Number.isFinite(scheduledMs) || scheduledMs > nowMs) continue;
      // Never blast stages that became due more than 48h ago
      if (nowMs - scheduledMs > AUTO_SEND_MAX_OVERDUE_MS) continue;

      const resolved = resolveEffectiveTemplate(db, prop.id, rule.key, b.guest_lang || 'en');
      if (!resolved) continue;

      const vars = buildReservationTemplateVars(
        prop,
        {
          id: b.id,
          status: b.status,
          guest_first: b.guest_first,
          guest_last: b.guest_last,
          checkin: b.checkin,
          checkout: b.checkout,
          nights: b.nights,
          reservation_no: b.reservation_no,
          ota: b.ota,
          adults: b.act_ttl !== null && b.act_ttl !== undefined ? b.act_ttl : b.adults,
          children: b.act_ttl !== null && b.act_ttl !== undefined ? 0 : b.children,
        },
        b.guest_lang || 'en',
        { db }
      );
      const { rendered, unresolved } = renderTemplateBody(resolved.template.body, vars);
      if (unresolved.length > 0) continue;

      const didAttempt = await runSerializedForReservation(b.id, async () => {
        // Re-verify stage state and send locks atomically inside the per-reservation lock
        const freshStage = db
          .prepare('SELECT state FROM reservation_stages WHERE reservation_id = ? AND stage_key = ?')
          .get(b.id, rule.stageKey) as { state: string } | undefined;
        const freshState = freshStage?.state || 'N_Send';
        if (!['N_Send', 'Draft', 'Queued'].includes(freshState)) return false;

        const activeLock = db
          .prepare(`SELECT id FROM drafts WHERE reservation_id = ? AND state IN ('check', 'sending') LIMIT 1`)
          .get(b.id) as { id: number } | undefined;
        if (activeLock) return false;

        const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
        const recentDup = db
          .prepare(
            `SELECT id FROM messages
             WHERE reservation_id = ? AND direction = 'host' AND trim(body_original) = trim(?) AND sent_at >= ?
             LIMIT 1`
          )
          .get(b.id, rendered, fiveMinAgo) as { id: number } | undefined;
        if (recentDup) return false;

        const idempotencyKey = `auto:${b.id}:${rule.stageKey}:${Date.now()}`;
        const delivery = await dispatchGuestMessage(db, {
          beds24BookingId: b.beds24_ref,
          body: rendered,
          idempotencyKey,
        });

        const nowIso = new Date().toISOString();
        if (delivery.status === 'sent') {
          db.prepare(
            `INSERT OR IGNORE INTO messages (beds24_message_id, reservation_id, direction, source, sent_at, body_original, source_lang, translation_status)
             VALUES (?, ?, 'host', 'beds24', ?, ?, ?, 'none')`
          ).run(delivery.beds24MessageId, b.id, nowIso, rendered, b.guest_lang || 'en');

          db.prepare(
            `INSERT INTO reservation_stages (reservation_id, stage_key, state, sent_at, updated_at, updated_by)
             VALUES (?, ?, 'Y_Sent', ?, ?, 'auto-scheduler')
             ON CONFLICT(reservation_id, stage_key) DO UPDATE SET state = 'Y_Sent', sent_at = excluded.sent_at, updated_at = excluded.updated_at, updated_by = 'auto-scheduler'`
          ).run(b.id, rule.stageKey, nowIso, nowIso);

          db.prepare(`DELETE FROM drafts WHERE reservation_id = ? AND state = 'draft'`).run(b.id);
          db.prepare(`UPDATE reservations SET needs_reply = 0, modified_at = ? WHERE id = ?`).run(nowIso, b.id);
          byStage.set(rule.stageKey, {
            id: cur?.id || 0,
            reservation_id: b.id,
            stage_key: rule.stageKey,
            state: 'Y_Sent',
            sent_at: nowIso,
            updated_at: nowIso,
            updated_by: 'auto-scheduler',
          });
          recordAudit(db, 'auto-scheduler', 'auto_send_stage', 'reservation', b.id, null, {
            stage: rule.stageKey,
            beds24MessageId: delivery.beds24MessageId,
          });
          emitAppEvent({ type: 'message_added', reservationId: b.id, propertyId: b.property_id });
        } else if (delivery.status === 'check') {
          // Record uncertain delivery lock so the 3-min scheduler NEVER loops duplicate sends
          db.prepare(
            `INSERT INTO reservation_stages (reservation_id, stage_key, state, updated_at, updated_by)
             VALUES (?, ?, 'Check', ?, 'auto-scheduler')
             ON CONFLICT(reservation_id, stage_key) DO UPDATE SET state = 'Check', updated_at = excluded.updated_at, updated_by = 'auto-scheduler'`
          ).run(b.id, rule.stageKey, nowIso);
          db.prepare(
            `INSERT INTO drafts (reservation_id, template_key, origin, language, body, state, idempotency_key, error_detail, updated_by, updated_at)
             VALUES (?, ?, 'template', ?, ?, 'check', ?, ?, 'auto-scheduler', ?)`
          ).run(b.id, rule.key, b.guest_lang || 'en', rendered, idempotencyKey, delivery.detail, nowIso);
          byStage.set(rule.stageKey, {
            id: cur?.id || 0,
            reservation_id: b.id,
            stage_key: rule.stageKey,
            state: 'Check',
            sent_at: null,
            updated_at: nowIso,
            updated_by: 'auto-scheduler',
          });
          recordAudit(db, 'auto-scheduler', 'auto_send_uncertain', 'reservation', b.id, null, {
            stage: rule.stageKey,
            detail: delivery.detail,
          });
          emitAppEvent({ type: 'reservation_updated', reservationId: b.id, propertyId: b.property_id });
        }

        return true;
      });

      if (didAttempt) attempted++;
    }
  }

  return attempted;
}

export function rescheduleBackgroundTasks(): SchedulerStatus {
  const st = getState();
  if (st.syncTimer) {
    clearInterval(st.syncTimer);
    st.syncTimer = null;
  }
  if (st.pollTimer) {
    clearInterval(st.pollTimer);
    st.pollTimer = null;
  }

  const db = getDb();
  const settings = readSettings(db);
  st.syncMin = Math.max(5, Math.min(120, settings.sync_min || 10));
  st.pollMin = Math.max(2, Math.min(60, settings.poll_min || 3));
  st.initialized = true;

  if (isTestEnv() || !isBeds24Configured()) {
    return getSchedulerStatus();
  }

  st.syncTimer = setInterval(async () => {
    if (st.syncRunning || st.pollRunning) return;
    st.syncRunning = true;
    const errors: string[] = [];
    const runIsolated = async (label: string, fn: () => unknown | Promise<unknown>) => {
      try {
        await fn();
      } catch (err) {
        errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    try {
      const conn = getDb();
      await runIsolated('integrity', () => maybeRunDailyIntegrityCheck(conn));
      await runIsolated('backup', () => maybeRunScheduledLocalBackup(conn));
      await runIsolated('pricing_alerts', () => maybeRunProactivePricingAlerts(conn));
      await runIsolated('incremental_sync', async () => {
        await runIncrementalSync(conn);
        st.lastSyncAt = new Date().toISOString();
      });
      await runIsolated('availability', () => maybeRunDailyAvailabilityWindows(conn));
      void maybeSyncPier6ResLookup(conn);
      void maybeSyncBeds24Reviews(conn);
      await runIsolated('checkin_cleanup', () => runCheckinRetentionAndCleanup(conn));
      await runIsolated('auto_send', async () => {
        const sent = await processScheduledAutoSends(conn);
        if (sent > 0) st.lastAutoSendAt = new Date().toISOString();
      });
      await runIsolated('reminders', () => processDueReservationReminders(conn));
      st.lastError = errors.length > 0 ? errors.join(' | ').slice(0, 400) : null;
    } catch (err) {
      st.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      st.syncRunning = false;
    }
  }, st.syncMin * 60_000);
  if (typeof st.syncTimer.unref === 'function') st.syncTimer.unref();

  st.pollTimer = setInterval(async () => {
    if (st.syncRunning || st.pollRunning) return;
    st.pollRunning = true;
    const errors: string[] = [];
    const runIsolated = async (label: string, fn: () => unknown | Promise<unknown>) => {
      try {
        await fn();
      } catch (err) {
        errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    try {
      const conn = getDb();
      await runIsolated('messages_sync', async () => {
        await syncMessagesOnly(conn);
        st.lastPollAt = new Date().toISOString();
      });
      await runIsolated('auto_send', async () => {
        const sent = await processScheduledAutoSends(conn);
        if (sent > 0) st.lastAutoSendAt = new Date().toISOString();
      });
      await runIsolated('reminders', () => processDueReservationReminders(conn));
      st.lastError = errors.length > 0 ? errors.join(' | ').slice(0, 400) : null;
    } catch (err) {
      st.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      st.pollRunning = false;
    }
  }, st.pollMin * 60_000);
  if (typeof st.pollTimer.unref === 'function') st.pollTimer.unref();

  return getSchedulerStatus();
}

export function ensureBackgroundScheduler(): SchedulerStatus {
  const st = getState();
  if (!st.initialized) {
    return rescheduleBackgroundTasks();
  }
  return getSchedulerStatus();
}

export function getSchedulerStatus(): SchedulerStatus {
  const st = getState();
  return {
    active: Boolean(st.syncTimer && st.pollTimer),
    syncMin: st.syncMin,
    pollMin: st.pollMin,
    lastSyncAt: st.lastSyncAt,
    lastPollAt: st.lastPollAt,
    lastAutoSendAt: st.lastAutoSendAt,
    lastError: st.lastError,
  };
}
