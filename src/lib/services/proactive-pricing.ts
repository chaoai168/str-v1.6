import type { DatabaseSync } from 'node:sqlite';
import { recordHomeFeedEvent } from './ops';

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

/**
 * Deterministic proactive pricing & occupancy vs competitor scanner.
 * Inspects the next 30 days across all active properties and posts crisp, deduplicated
 * daily recommendations to the Home action feed (`pricing_recommendation`):
 *   1. Floor breach: open dates priced below `floor_40`
 *   2. Revenue capture (`raise`): >=2 open dates where >=75% of comps are booked and our rate is >=15% below comp median
 *   3. Occupancy rescue (`trim`): >=5 open nights in next 14d where our rate is >=15% above comp median and > floor_40
 */
export function evaluateProactivePricingAlerts(
  db: DatabaseSync,
  nowMs = Date.now()
): { created: number; scannedProperties: number } {
  const todayJst = jstDateOffset(nowMs, 0);
  const end14 = jstDateOffset(nowMs, 14);
  const end30 = jstDateOffset(nowMs, 30);

  const props = db
    .prepare(
      `SELECT p.id, p.code, p.name_en, COALESCE(e.floor_40, 0) AS floor_40
       FROM properties p
       LEFT JOIN property_economics e ON e.property_id = p.id
       WHERE p.active = 1
       ORDER BY p.code`
    )
    .all() as Array<{ id: number; code: string; name_en: string; floor_40: number }>;

  let created = 0;

  for (const p of props) {
    const rates = db
      .prepare(
        `SELECT stay_date, COALESCE(final_price, b24_price) AS price, rooms_avail
         FROM daily_rates
         WHERE property_id = ? AND stay_date >= ? AND stay_date <= ?`
      )
      .all(p.id, todayJst, end30) as Array<{ stay_date: string; price: number | null; rooms_avail: number | null }>;

    const openRates = rates.filter((r) => (r.rooms_avail ?? 0) > 0 && typeof r.price === 'number' && r.price > 0);
    if (openRates.length === 0) continue;

    // 1. Floor breach check
    if (p.floor_40 > 0) {
      const belowFloor = openRates.filter((r) => (r.price as number) < p.floor_40);
      if (belowFloor.length > 0) {
        const minPrice = Math.min(...belowFloor.map((r) => r.price as number));
        const inserted = recordHomeFeedEvent(db, {
          eventType: 'pricing_recommendation',
          dedupKey: `pricing_rec:${p.code}:floor:${todayJst}`,
          propertyId: p.id,
          payload: {
            propertyCode: p.code,
            propertyName: p.name_en,
            pricingSignal: 'floor',
            pricingSummary: `${belowFloor.length} open nights below ${fmtYen(p.floor_40)} floor (min ${fmtYen(minPrice)})`,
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

    // 2. High-demand underpriced dates (comps >=75% booked & our rate <= 85% of comp median)
    const raiseHits: Array<{ date: string; ours: number; comp: number }> = [];
    // 3. Near-term unsold overpriced dates (next 14d, our rate >= 115% of comp median & above floor_40)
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
      const avgOurs = Math.round(raiseHits.reduce((a, x) => a + x.ours, 0) / raiseHits.length);
      const avgComp = Math.round(raiseHits.reduce((a, x) => a + x.comp, 0) / raiseHits.length);
      const upside = Math.max(0, avgComp - avgOurs);
      const inserted = recordHomeFeedEvent(db, {
        eventType: 'pricing_recommendation',
        dedupKey: `pricing_rec:${p.code}:raise:${todayJst}`,
        propertyId: p.id,
        payload: {
          propertyCode: p.code,
          propertyName: p.name_en,
          pricingSignal: 'raise',
          pricingSummary: `Raise rate: ${raiseHits.length} high-demand nights (comps ≥75% full) · Ours ${fmtYen(avgOurs)} vs Comps ${fmtYen(avgComp)} (+${fmtYen(upside)}/n)`,
        },
      });
      if (inserted) created++;
    }

    if (trimHits.length >= 5) {
      const avgOurs = Math.round(trimHits.reduce((a, x) => a + x.ours, 0) / trimHits.length);
      const avgComp = Math.round(trimHits.reduce((a, x) => a + x.comp, 0) / trimHits.length);
      const target = Math.max(p.floor_40, avgComp);
      const inserted = recordHomeFeedEvent(db, {
        eventType: 'pricing_recommendation',
        dedupKey: `pricing_rec:${p.code}:trim:${todayJst}`,
        propertyId: p.id,
        payload: {
          propertyCode: p.code,
          propertyName: p.name_en,
          pricingSignal: 'trim',
          pricingSummary: `Trim rate: ${trimHits.length} open nights in next 14d · Ours ${fmtYen(avgOurs)} vs Comps ${fmtYen(avgComp)} (suggest ~${fmtYen(target)})`,
        },
      });
      if (inserted) created++;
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
    const row = db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(SETTING_KEY) as { value_json: string } | undefined;
    if (row?.value_json) {
      const lastIso = JSON.parse(row.value_json) as string;
      const age = nowMs - Date.parse(lastIso);
      if (Number.isFinite(age) && age >= 0 && age < THROTTLE_MS) return;
    }
    evaluateProactivePricingAlerts(db, nowMs);
  } catch {
    // non-fatal
  }
}
