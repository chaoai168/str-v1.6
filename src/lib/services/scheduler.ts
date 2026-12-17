import type { DatabaseSync } from 'node:sqlite';
import { getDb, recordAudit } from '../db';
import type { MessageLang, PropertyRecord, ReservationStageRecord, StageKey } from '../types';
import { dispatchGuestMessage, isBeds24Configured, runIncrementalSync, syncMessagesOnly } from './beds24';
import { maybeRunDailyIntegrityCheck } from './integrity';
import { maybeRunScheduledLocalBackup } from './mirror';
import { maybeSyncPier6ResLookup } from './pier6-lookup';
import { maybeRunProactivePricingAlerts } from './proactive-pricing';
import { readSettings } from './settings';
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

/**
 * Scheduled Auto-Send processor (exact verified LIVE_AUTO rules):
 * - Runs ONLY when `write_on === true` AND `send_mode === 'LIVE_AUTO'`.
 * - Only processes `mode === 'auto'` stages (never ID_Ok, Mid_Stay, Review_ABB, or guest replies).
 * - Safety gates: confirmed booking only, prerequisite stage sent, stopIf not sent,
 *   no pending unanswered guest message, zero unresolved {{...}} placeholders.
 * - Routes through `dispatchGuestMessage` (respecting safe read-only lock until enabled).
 */
export async function processScheduledAutoSends(db: DatabaseSync, nowMs = Date.now()): Promise<number> {
  const settings = readSettings(db);
  if (!settings.write_on || settings.send_mode !== 'LIVE_AUTO') return 0;

  const bookings = db
    .prepare(
      `SELECT r.*
       FROM reservations r
       WHERE r.status = 'confirmed' AND (r.needs_reply = 0 OR r.reply_not_required = 1)`
    )
    .all() as Array<{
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
      if (!['N_Send', 'Draft', 'Queued'].includes(state)) continue;

      const scheduledMs = Date.parse(computeScheduledIso(rule, b));
      if (!Number.isFinite(scheduledMs) || scheduledMs > nowMs) continue;

      const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(b.property_id) as unknown as PropertyRecord;
      if (!prop) continue;
      const resolved = resolveEffectiveTemplate(db, prop.id, rule.key, b.guest_lang || 'en');
      if (!resolved) continue;

      const vars = buildReservationTemplateVars(
        prop,
        {
          guest_first: b.guest_first,
          guest_last: b.guest_last,
          checkin: b.checkin,
          checkout: b.checkout,
          nights: b.nights,
          reservation_no: b.reservation_no,
          ota: b.ota,
          adults: b.act_ttl ?? b.adults,
          children: b.act_ttl ? 0 : b.children,
        },
        b.guest_lang || 'en'
      );
      const { rendered, unresolved } = renderTemplateBody(resolved.template.body, vars);
      if (unresolved.length > 0) continue;

      const delivery = await dispatchGuestMessage(db, {
        beds24BookingId: b.beds24_ref,
        body: rendered,
        idempotencyKey: `auto:${b.id}:${rule.stageKey}`,
      });
      attempted++;

      if (delivery.status === 'sent') {
        const sentIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO reservation_stages (reservation_id, stage_key, state, sent_at, updated_at, updated_by)
           VALUES (?, ?, 'Y_Sent', ?, ?, 'auto-scheduler')
           ON CONFLICT(reservation_id, stage_key) DO UPDATE SET state = 'Y_Sent', sent_at = excluded.sent_at, updated_at = excluded.updated_at, updated_by = 'auto-scheduler'`
        ).run(b.id, rule.stageKey, sentIso, sentIso);
        recordAudit(db, 'auto-scheduler', 'auto_send_stage', 'reservation', b.id, null, {
          stage: rule.stageKey,
          beds24MessageId: delivery.beds24MessageId,
        });
      }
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
    try {
      const conn = getDb();
      maybeRunDailyIntegrityCheck(conn);
      maybeRunScheduledLocalBackup(conn);
      maybeRunProactivePricingAlerts(conn);
      await runIncrementalSync(conn);
      void maybeSyncPier6ResLookup(conn);
      st.lastSyncAt = new Date().toISOString();
      const sent = await processScheduledAutoSends(conn);
      if (sent > 0) st.lastAutoSendAt = new Date().toISOString();
      st.lastError = null;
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
    try {
      const conn = getDb();
      await syncMessagesOnly(conn);
      st.lastPollAt = new Date().toISOString();
      const sent = await processScheduledAutoSends(conn);
      if (sent > 0) st.lastAutoSendAt = new Date().toISOString();
      st.lastError = null;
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
