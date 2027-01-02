import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import { isBeds24Configured, pushBeds24DailyPrices, runIncrementalSync } from './beds24';
import { todayJstDate } from './checkin-crypto';
import { emitAppEvent } from './events';
import { refreshAllPipelineHealth, type SystemHealthOverview } from './health';
import { scheduleInstantMirrorUpdate } from './mirror';
import { readSettings } from './settings';

export interface AutoHealResult {
  financialsRepaired: number;
  floorDatesRaised: number;
  beds24Synced: boolean;
  actionsTaken: string[];
  health: SystemHealthOverview;
}

/**
 * Proactive Self-Healing Engine:
 * Automatically repairs derivable financial gaps, syncs live Beds24 data when configured,
 * and optionally rescues below-floor unbooked dates — turning passive alerts into 1-click fixes.
 */
export async function runProactiveAutoHeal(
  db: DatabaseSync,
  actorEmail: string,
  opts: { syncBeds24?: boolean; raiseBelowFloor?: boolean } = {}
): Promise<AutoHealResult> {
  const actionsTaken: string[] = [];

  // 1. Auto-backfill missing act_clean, mgmt_fee, and margin from Single-Source-of-Truth property_economics
  const rowsToFix = db
    .prepare(
      `SELECT r.id, r.subtotal, r.cleaning_fee, r.payout, r.act_clean, r.mgmt_fee, r.margin,
              COALESCE(e.clean_cost, 0) AS econ_clean,
              COALESCE(e.mgmt_fee_pct, 0) AS econ_mgmt_pct
       FROM reservations r
       LEFT JOIN property_economics e ON e.property_id = r.property_id
       WHERE r.status IN ('confirmed', 'archived')
         AND r.payout IS NOT NULL AND r.payout > 0
         AND (r.act_clean IS NULL OR r.mgmt_fee IS NULL OR r.margin IS NULL)`
    )
    .all() as Array<{
    id: number;
    subtotal: number | null;
    cleaning_fee: number | null;
    payout: number;
    act_clean: number | null;
    mgmt_fee: number | null;
    margin: number | null;
    econ_clean: number;
    econ_mgmt_pct: number;
  }>;

  let financialsRepaired = 0;
  if (rowsToFix.length > 0) {
    db.exec('BEGIN');
    try {
      const stmt = db.prepare(`UPDATE reservations SET act_clean = ?, mgmt_fee = ?, margin = ? WHERE id = ?`);
      for (const r of rowsToFix) {
        const clean = r.act_clean !== null ? r.act_clean : r.econ_clean;
        const mgmt =
          r.mgmt_fee !== null
            ? r.mgmt_fee
            : Math.round(Math.max(0, r.payout - (r.cleaning_fee || 0)) * (r.econ_mgmt_pct / 100));
        const margin = r.margin !== null ? r.margin : Math.round(r.payout - clean - mgmt);
        stmt.run(clean, mgmt, margin, r.id);
        financialsRepaired++;
      }
      db.exec('COMMIT');
      actionsTaken.push(`Auto-calculated missing cleaning, mgmt fee & gross margin on ${financialsRepaired} reservations.`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // 2. Optionally raise any unbooked dates below 40% floor up to their active 40% floor (in Safe Preview / Live)
  let floorDatesRaised = 0;
  if (opts.raiseBelowFloor) {
    const todayIso = todayJstDate();
    const settings = readSettings(db);
    const isLive = Boolean(settings.pricing_write_on);
    const mode = isLive ? 'live' : 'safe_preview';
    const below = db
      .prepare(
        `SELECT d.property_id, d.stay_date, d.b24_price, e.floor_40
         FROM daily_rates d
         JOIN property_economics e ON e.property_id = d.property_id
         WHERE d.stay_date >= ? AND d.stay_date <= date(?, '+90 days')
           AND COALESCE(d.rooms_avail, 1) > 0
           AND d.b24_price IS NOT NULL AND d.b24_price < e.floor_40
           AND NOT EXISTS (
             SELECT 1 FROM reservations r
             WHERE r.property_id = d.property_id AND r.status = 'confirmed'
               AND r.checkin <= d.stay_date AND r.checkout > d.stay_date
           )`
      )
      .all(todayIso, todayIso) as Array<{ property_id: number; stay_date: string; b24_price: number; floor_40: number }>;

    if (below.length > 0) {
      const now = new Date().toISOString();
      if (isLive && isBeds24Configured()) {
        await pushBeds24DailyPrices(
          db,
          below.map((b) => ({ propertyId: b.property_id, date: b.stay_date, priceJpy: b.floor_40 }))
        );
      }
      const nextStatus = isLive ? 'posted' : 'preview';
      db.exec('BEGIN');
      try {
        for (const b of below) {
          if (isLive) {
            db.prepare(
              `UPDATE daily_rates
               SET final_price = ?, b24_price = ?, decision_status = ?, decision_updated_at = ?, decision_by = ?,
                   decision_note = 'Auto-healed to 40% margin floor'
               WHERE property_id = ? AND stay_date = ?`
            ).run(b.floor_40, b.floor_40, nextStatus, now, actorEmail, b.property_id, b.stay_date);
          } else {
            db.prepare(
              `UPDATE daily_rates
               SET final_price = ?, decision_status = ?, decision_updated_at = ?, decision_by = ?,
                   decision_note = 'Auto-heal preview (40% margin floor)'
               WHERE property_id = ? AND stay_date = ?`
            ).run(b.floor_40, nextStatus, now, actorEmail, b.property_id, b.stay_date);
          }
          floorDatesRaised++;
        }
        db.exec('COMMIT');
        actionsTaken.push(`Raised ${floorDatesRaised} below-floor nights to 40% floor (${mode}).`);
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  // 3. Optionally trigger live Beds24 sync
  let beds24Synced = false;
  if (opts.syncBeds24 && isBeds24Configured()) {
    try {
      const syncRes = await runIncrementalSync(db);
      beds24Synced = true;
      actionsTaken.push(syncRes.detail);
    } catch (err) {
      actionsTaken.push(`Beds24 sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (financialsRepaired > 0 || floorDatesRaised > 0) {
    recordAudit(db, actorEmail, 'system.auto_heal', 'system', 'v14', null, {
      financialsRepaired,
      floorDatesRaised,
      beds24Synced,
    });
    emitAppEvent({ type: 'sync_completed' });
    scheduleInstantMirrorUpdate(db);
  }

  const health = refreshAllPipelineHealth(db);
  return { financialsRepaired, floorDatesRaised, beds24Synced, actionsTaken, health };
}
