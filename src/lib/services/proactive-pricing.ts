import type { DatabaseSync } from 'node:sqlite';
import { recordHomeFeedEvent } from './ops';
import { PROPERTY_GROUPS_V2 } from './pricing-v2-config';

const SETTING_KEY = 'proactive_pricing_last_at';
const THROTTLE_MS = 6 * 3_600_000;

function jstDateOffset(nowMs: number, deltaDays: number): string {
  return new Date(nowMs + 9 * 3_600_000 + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function fmtYen(n: number): string {
  return `¥${Math.round(n).toLocaleString('en-US')}`;
}

function roundTo500(n: number): number {
  return Math.max(1000, Math.round(n / 500) * 500);
}

function fmtMmDd(iso: string): string {
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
}

/**
 * Collapses sorted ISO dates into compact human ranges, e.g. ["2026-12-14","2026-12-15","2026-12-18"] -> "12/14–12/15, 12/18"
 */
export function formatCompactDateRanges(isoDates: string[]): string {
  const unique = [...new Set(isoDates)].sort();
  if (!unique.length) return '';
  const ranges: Array<[string, string]> = [];
  let start = unique[0];
  let prev = unique[0];
  for (let i = 1; i < unique.length; i++) {
    const cur = unique[i];
    const diffDays = Math.round((Date.parse(`${cur}T00:00:00Z`) - Date.parse(`${prev}T00:00:00Z`)) / 86_400_000);
    if (diffDays === 1) {
      prev = cur;
    } else {
      ranges.push([start, prev]);
      start = cur;
      prev = cur;
    }
  }
  ranges.push([start, prev]);
  const labels = ranges.map(([a, b]) => (a === b ? fmtMmDd(a) : `${fmtMmDd(a)}–${fmtMmDd(b)}`));
  if (labels.length <= 3) return labels.join(', ');
  return `${labels.slice(0, 2).join(', ')} +${labels.length - 2} more`;
}

export function resolvePricingGroupId(propertyCode: string): string {
  const found = PROPERTY_GROUPS_V2.find((g) => g.propertyCodes.includes(propertyCode));
  return found?.id || 'tokinoma';
}

/**
 * Deterministic proactive pricing & occupancy vs competitor scanner.
 * Posts crisp, deduplicated recommendations to Home with exact date ranges, target price,
 * and deep-link coordinates (`pricingGroupId`, `pricingStartDate`) so clicking View opens
 * the exact property group scrolled directly to that date.
 */
export function evaluateProactivePricingAlerts(
  db: DatabaseSync,
  nowMs = Date.now()
): { created: number; scannedProperties: number } {
  const todayJst = jstDateOffset(nowMs, 0);
  const end14 = jstDateOffset(nowMs, 14);
  const end30 = jstDateOffset(nowMs, 30);

  // Retire legacy v1 pricing_recommendation items that lacked date ranges & target price
  try {
    db.prepare(
      `UPDATE home_feed_items
       SET status = 'done', done_at = datetime('now')
       WHERE event_type = 'pricing_recommendation'
         AND status = 'open'
         AND dedup_key LIKE 'pricing_rec:%'`
    ).run();
  } catch {
    // non-fatal
  }

  const props = db
    .prepare(
      `SELECT p.id, p.code, p.name_en,
              COALESCE(e.floor_40, 0) AS floor_40,
              COALESCE(e.soft_ceiling, 0) AS soft_ceiling
       FROM properties p
       LEFT JOIN property_economics e ON e.property_id = p.id
       WHERE p.active = 1
       ORDER BY p.code`
    )
    .all() as Array<{ id: number; code: string; name_en: string; floor_40: number; soft_ceiling: number }>;

  let created = 0;

  for (const p of props) {
    const groupId = resolvePricingGroupId(p.code);
    const rates = db
      .prepare(
        `SELECT stay_date, COALESCE(final_price, b24_price) AS price, rooms_avail
         FROM daily_rates
         WHERE property_id = ? AND stay_date >= ? AND stay_date <= ?
         ORDER BY stay_date ASC`
      )
      .all(p.id, todayJst, end30) as Array<{ stay_date: string; price: number | null; rooms_avail: number | null }>;

    const openRates = rates.filter((r) => (r.rooms_avail ?? 0) > 0 && typeof r.price === 'number' && r.price > 0);
    if (openRates.length === 0) continue;

    // 1. Floor breach check
    if (p.floor_40 > 0) {
      const belowFloor = openRates.filter((r) => (r.price as number) < p.floor_40);
      if (belowFloor.length > 0) {
        const dates = belowFloor.map((r) => r.stay_date);
        const periodLabel = formatCompactDateRanges(dates);
        const minPrice = Math.min(...belowFloor.map((r) => r.price as number));
        const targetPrice = roundTo500(p.floor_40);
        const inserted = recordHomeFeedEvent(db, {
          eventType: 'pricing_recommendation',
          dedupKey: `pricing_rec2:${p.code}:floor:${todayJst}`,
          propertyId: p.id,
          payload: {
            propertyCode: p.code,
            propertyName: p.name_en,
            pricingGroupId: groupId,
            pricingSignal: 'floor',
            pricingPeriod: periodLabel,
            pricingStartDate: dates[0],
            pricingEndDate: dates[dates.length - 1],
            pricingCurrentPrice: minPrice,
            pricingTargetPrice: targetPrice,
            pricingSummary: `${periodLabel} (${dates.length}n) · ${fmtYen(minPrice)} → ${fmtYen(targetPrice)} (40% floor)`,
          },
        });
        if (inserted) created++;
      }
    }

    // Load comp availability & comp quotes for this property in the 30-day window
    const compAvailRows = db
      .prepare(
        `SELECT stay_date,
                COUNT(*) AS total_comps,
                SUM(CASE WHEN available = 0 THEN 1 ELSE 0 END) AS booked_comps
         FROM comp_availability
         WHERE property_id = ? AND stay_date >= ? AND stay_date <= ?
         GROUP BY stay_date`
      )
      .all(p.id, todayJst, end30) as Array<{ stay_date: string; total_comps: number; booked_comps: number }>;
    const availByDate = new Map(compAvailRows.map((r) => [r.stay_date, r]));

    const compQuoteRows = db
      .prepare(
        `SELECT stay_date, night_rate
         FROM comp_quotes
         WHERE property_id = ? AND stay_date >= ? AND stay_date <= ? AND night_rate > 0`
      )
      .all(p.id, todayJst, end30) as Array<{ stay_date: string; night_rate: number }>;
    const quotesByDate = new Map<string, number[]>();
    for (const q of compQuoteRows) {
      const arr = quotesByDate.get(q.stay_date) || [];
      arr.push(q.night_rate);
      quotesByDate.set(q.stay_date, arr);
    }

    const raiseHits: Array<{ date: string; ours: number; comp: number }> = [];
    const trimHits: Array<{ date: string; ours: number; comp: number }> = [];

    for (const r of openRates) {
      const ours = r.price as number;
      const compMed = median(quotesByDate.get(r.stay_date) || []);
      if (!compMed || compMed <= 0) continue;

      const av = availByDate.get(r.stay_date);
      const compBookedRatio = av && av.total_comps >= 2 ? av.booked_comps / av.total_comps : 0;

      if (compBookedRatio >= 0.75 && ours <= compMed * 0.85) {
        raiseHits.push({ date: r.stay_date, ours, comp: compMed });
      }
      if (r.stay_date <= end14 && ours >= compMed * 1.15 && ours > p.floor_40) {
        trimHits.push({ date: r.stay_date, ours, comp: compMed });
      }
    }

    if (raiseHits.length >= 2) {
      const dates = raiseHits.map((x) => x.date);
      const periodLabel = formatCompactDateRanges(dates);
      const avgOurs = Math.round(raiseHits.reduce((a, x) => a + x.ours, 0) / raiseHits.length);
      const avgComp = Math.round(raiseHits.reduce((a, x) => a + x.comp, 0) / raiseHits.length);
      // Conservative 60% step toward comp median, capped by soft_ceiling (when configured)
      const rawTarget = avgOurs + (avgComp - avgOurs) * 0.6;
      const cappedTarget = p.soft_ceiling > 0 ? Math.min(p.soft_ceiling, rawTarget) : rawTarget;
      const targetPrice = roundTo500(Math.max(p.floor_40, avgOurs + 1000, cappedTarget));
      if (targetPrice > avgOurs) {
        const inserted = recordHomeFeedEvent(db, {
          eventType: 'pricing_recommendation',
          dedupKey: `pricing_rec2:${p.code}:raise:${todayJst}`,
          propertyId: p.id,
          payload: {
            propertyCode: p.code,
            propertyName: p.name_en,
            pricingGroupId: groupId,
            pricingSignal: 'raise',
            pricingPeriod: periodLabel,
            pricingStartDate: dates[0],
            pricingEndDate: dates[dates.length - 1],
            pricingCurrentPrice: avgOurs,
            pricingTargetPrice: targetPrice,
            pricingSummary: `${periodLabel} (${dates.length}n) · ${fmtYen(avgOurs)} → ${fmtYen(targetPrice)} (Comps ${fmtYen(avgComp)})`,
          },
        });
        if (inserted) created++;
      }
    }

    if (trimHits.length >= 5) {
      const dates = trimHits.map((x) => x.date);
      const periodLabel = formatCompactDateRanges(dates);
      const avgOurs = Math.round(trimHits.reduce((a, x) => a + x.ours, 0) / trimHits.length);
      const avgComp = Math.round(trimHits.reduce((a, x) => a + x.comp, 0) / trimHits.length);
      const targetPrice = roundTo500(Math.max(p.floor_40, avgComp));
      if (targetPrice < avgOurs) {
        const inserted = recordHomeFeedEvent(db, {
          eventType: 'pricing_recommendation',
          dedupKey: `pricing_rec2:${p.code}:trim:${todayJst}`,
          propertyId: p.id,
          payload: {
            propertyCode: p.code,
            propertyName: p.name_en,
            pricingGroupId: groupId,
            pricingSignal: 'trim',
            pricingPeriod: periodLabel,
            pricingStartDate: dates[0],
            pricingEndDate: dates[dates.length - 1],
            pricingCurrentPrice: avgOurs,
            pricingTargetPrice: targetPrice,
            pricingSummary: `${periodLabel} (${dates.length}n) · ${fmtYen(avgOurs)} → ${fmtYen(targetPrice)} (Comps ${fmtYen(avgComp)})`,
          },
        });
        if (inserted) created++;
      }
    }
  }

  try {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(SETTING_KEY, JSON.stringify(new Date(nowMs).toISOString()), new Date(nowMs).toISOString());
  } catch {
    // non-fatal
  }

  return { created, scannedProperties: props.length };
}

export function maybeRunProactivePricingAlerts(db: DatabaseSync, nowMs = Date.now()): void {
  try {
    // If legacy v1 pricing_rec items are still open, re-run immediately to upgrade them to v2 with dates & target prices
    const legacyCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM home_feed_items
           WHERE event_type = 'pricing_recommendation' AND status = 'open' AND dedup_key LIKE 'pricing_rec:%'`
        )
        .get() as { c: number }
    ).c;

    if (legacyCount === 0) {
      const row = db
        .prepare('SELECT value_json FROM settings WHERE key = ?')
        .get(SETTING_KEY) as { value_json: string } | undefined;
      if (row?.value_json) {
        const lastIso = JSON.parse(row.value_json) as string;
        const age = nowMs - Date.parse(lastIso);
        if (Number.isFinite(age) && age >= 0 && age < THROTTLE_MS) return;
      }
    }
    evaluateProactivePricingAlerts(db, nowMs);
  } catch {
    // non-fatal
  }
}
