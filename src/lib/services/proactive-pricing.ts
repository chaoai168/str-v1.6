import type { DatabaseSync } from 'node:sqlite';
import { recordHomeFeedEvent } from './ops';
import {
  PROPERTY_GROUPS_V2,
  calcAirbnbCleaningFee,
  parseCompetitorMeta,
  resolvePeriodsForWindow,
  type RegionKey,
  type SeasonTier,
} from './pricing-v2-config';

const SETTING_KEY = 'proactive_pricing_last_at';
const THROTTLE_MS = 6 * 3_600_000;
const HORIZON_DAYS = 120;

function jstDateOffset(nowMs: number, deltaDays: number): string {
  return new Date(nowMs + 9 * 3_600_000 + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function addDaysIso(iso: string, delta: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

function diffDaysIso(startIso: string, endIso: string): number {
  return Math.round((Date.parse(`${endIso}T00:00:00Z`) - Date.parse(`${startIso}T00:00:00Z`)) / 86_400_000);
}

function parseTsMs(ts: string | null | undefined): number {
  if (!ts) return NaN;
  return Date.parse(ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`);
}

function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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
    if (diffDaysIso(prev, cur) === 1) {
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

function resolveRegionKey(propertyCode: string): RegionKey {
  const found = PROPERTY_GROUPS_V2.find((g) => g.propertyCodes.includes(propertyCode));
  return found?.region || 'S';
}

function targetPaceOccPct(avgLeadDays: number, tier: SeasonTier): number {
  if (avgLeadDays >= 75) {
    return tier === 'Peak' ? 35 : tier === 'High' ? 25 : 20;
  }
  if (avgLeadDays >= 45) {
    return tier === 'Peak' ? 50 : tier === 'High' ? 40 : 35;
  }
  return tier === 'Peak' ? 65 : tier === 'High' ? 55 : 50;
}

/**
 * Multi-factor, 0–120 day STR Revenue Management scanner (V3):
 * 1. Ground-truth booked exclusion via confirmed `reservations` (never recommends booked nights).
 * 2. Lead-time perishability: 1–14d Fill Mode (no raises), 15–44d Balanced, 45–120d Yield Mode (Jan–Mar peak focus).
 * 3. Orphan gap protection: 1–2n gaps sandwiched between bookings never get raises; flagged for gap discount above floor.
 * 4. Own booking pace & 72h pickup velocity per seasonal period.
 * 5. Anti-survivorship & 180-day Minpaku outlier filter + all-in cleaning/capacity parity normalization.
 * 6. Strict 40% contribution floor & disciplined step caps (+10–25% max per raise).
 */
export function evaluateProactivePricingAlerts(
  db: DatabaseSync,
  nowMs = Date.now()
): { created: number; scannedProperties: number } {
  const todayJst = jstDateOffset(nowMs, 0);
  const tomorrowJst = jstDateOffset(nowMs, 1);
  const end120 = jstDateOffset(nowMs, HORIZON_DAYS);
  const cutoff72hMs = nowMs - 72 * 3_600_000;

  // Retire legacy v1/v2 pricing_recommendation items so stale single-factor Dec alerts clear cleanly
  try {
    db.prepare(
      `UPDATE home_feed_items
       SET status = 'done', done_at = datetime('now')
       WHERE event_type = 'pricing_recommendation'
         AND status = 'open'
         AND (dedup_key LIKE 'pricing_rec:%' OR dedup_key LIKE 'pricing_rec2:%')`
    ).run();
  } catch {
    // non-fatal
  }

  const props = db
    .prepare(
      `SELECT p.id, p.code, p.name_en,
              COALESCE(e.floor_40, 0) AS floor_40,
              COALESCE(e.soft_ceiling, 0) AS soft_ceiling,
              COALESCE(e.clean_cost, 0) AS clean_cost,
              COALESCE(e.abb_clean_fee, 0) AS abb_clean_fee,
              COALESCE(e.base_guests, 2) AS base_guests
       FROM properties p
       LEFT JOIN property_economics e ON e.property_id = p.id
       WHERE p.active = 1
       ORDER BY p.code`
    )
    .all() as Array<{
    id: number;
    code: string;
    name_en: string;
    floor_40: number;
    soft_ceiling: number;
    clean_cost: number;
    abb_clean_fee: number;
    base_guests: number;
  }>;

  let created = 0;

  for (const p of props) {
    const groupId = resolvePricingGroupId(p.code);
    const region = resolveRegionKey(p.code);
    const ourAbbCleanFee = p.clean_cost > 0 ? calcAirbnbCleaningFee(p.clean_cost) : Math.round(p.abb_clean_fee || 0);
    const ourBaseGuests = Math.max(1, p.base_guests || 2);

    // 1. Ground-truth reservations (confirmed + recent cancelled for 72h pickup)
    const resRows = db
      .prepare(
        `SELECT status, checkin, checkout, received_at, cancelled_at, modified_at
         FROM reservations
         WHERE property_id = ?
           AND status IN ('confirmed', 'cancelled')
           AND checkout >= ?
           AND checkin <= ?`
      )
      .all(p.id, todayJst, addDaysIso(end120, 2)) as Array<{
      status: string;
      checkin: string;
      checkout: string;
      received_at: string | null;
      cancelled_at: string | null;
      modified_at: string | null;
    }>;

    const bookedSet = new Set<string>();
    const netPickupByDate = new Map<string, number>();

    for (const r of resRows) {
      const createdMs = parseTsMs(r.received_at);
      const cancelledMs = r.status === 'cancelled' ? parseTsMs(r.cancelled_at ?? r.modified_at) : NaN;
      const createdIn72h = Number.isFinite(createdMs) && createdMs > cutoff72hMs && createdMs <= nowMs;
      const cancelledIn72h = Number.isFinite(cancelledMs) && cancelledMs > cutoff72hMs && cancelledMs <= nowMs;
      const delta = (createdIn72h ? 1 : 0) + (cancelledIn72h ? -1 : 0);

      let cur = r.checkin < todayJst ? todayJst : r.checkin;
      const stop = r.checkout > addDaysIso(end120, 2) ? addDaysIso(end120, 2) : r.checkout;
      let safety = 0;
      while (cur < stop && safety < 160) {
        if (r.status === 'confirmed') bookedSet.add(cur);
        if (delta !== 0) netPickupByDate.set(cur, (netPickupByDate.get(cur) || 0) + delta);
        cur = addDaysIso(cur, 1);
        safety++;
      }
    }

    // 2. Load daily rates across [tomorrowJst, end120] and exclude all confirmed booked dates
    const rates = db
      .prepare(
        `SELECT stay_date, COALESCE(final_price, b24_price) AS price, rooms_avail
         FROM daily_rates
         WHERE property_id = ? AND stay_date >= ? AND stay_date <= ?
         ORDER BY stay_date ASC`
      )
      .all(p.id, tomorrowJst, end120) as Array<{ stay_date: string; price: number | null; rooms_avail: number | null }>;

    const openRates = rates.filter(
      (r) =>
        !bookedSet.has(r.stay_date) &&
        (r.rooms_avail === null || r.rooms_avail > 0) &&
        typeof r.price === 'number' &&
        r.price > 0
    );
    if (openRates.length === 0) continue;

    // 3. Detect 1–2 night orphan gaps sandwiched between confirmed bookings
    const orphanDates = new Set<string>();
    const openDateSet = new Set(openRates.map((r) => r.stay_date));
    let idx = 0;
    while (idx < openRates.length) {
      const runStart = openRates[idx].stay_date;
      let runEnd = runStart;
      let len = 1;
      while (idx + len < openRates.length && diffDaysIso(runEnd, openRates[idx + len].stay_date) === 1) {
        runEnd = openRates[idx + len].stay_date;
        len++;
      }
      if (len <= 2 && bookedSet.has(addDaysIso(runStart, -1)) && bookedSet.has(addDaysIso(runEnd, 1))) {
        for (let k = 0; k < len; k++) {
          orphanDates.add(openRates[idx + k].stay_date);
        }
      }
      idx += len;
    }

    // 4. Signal A: Floor Breach Check (any open night 1..120d below floor_40)
    if (p.floor_40 > 0) {
      const belowFloor = openRates.filter((r) => (r.price as number) < p.floor_40);
      if (belowFloor.length > 0) {
        const dates = belowFloor.map((r) => r.stay_date);
        const periodLabel = formatCompactDateRanges(dates);
        const minPrice = Math.min(...belowFloor.map((r) => r.price as number));
        const targetPrice = roundTo500(p.floor_40);
        const inserted = recordHomeFeedEvent(db, {
          eventType: 'pricing_recommendation',
          dedupKey: `pricing_rec3:${p.code}:floor:${todayJst}`,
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

    // 5. Load competitor metadata, quotes, and availability with anti-survivorship & 180-day outlier guard
    const compRows = db
      .prepare(`SELECT slot, name FROM competitors WHERE property_id = ? AND active = 1`)
      .all(p.id) as Array<{ slot: number; name: string }>;
    const compGuestsBySlot = new Map<number, number | null>();
    for (const c of compRows) {
      compGuestsBySlot.set(c.slot, parseCompetitorMeta(c.name).maxGuests);
    }

    const compAvailRows = db
      .prepare(
        `SELECT stay_date,
                COUNT(*) AS total_comps,
                SUM(CASE WHEN available = 0 THEN 1 ELSE 0 END) AS booked_comps
         FROM comp_availability
         WHERE property_id = ? AND stay_date >= ? AND stay_date <= ?
         GROUP BY stay_date`
      )
      .all(p.id, tomorrowJst, end120) as Array<{ stay_date: string; total_comps: number; booked_comps: number }>;
    const availByDate = new Map(compAvailRows.map((r) => [r.stay_date, r]));

    const compQuoteRows = db
      .prepare(
        `SELECT slot, stay_date, night_rate, cleaning_fee
         FROM comp_quotes
         WHERE property_id = ? AND stay_date >= ? AND stay_date <= ? AND night_rate > 0`
      )
      .all(p.id, tomorrowJst, end120) as Array<{
      slot: number;
      stay_date: string;
      night_rate: number;
      cleaning_fee: number | null;
    }>;

    // Identify 180-day Minpaku / luxury outlier comps (horizon median > 1.75x peer median when >=3 slots exist)
    const slotAllInRates = new Map<number, number[]>();
    for (const q of compQuoteRows) {
      const allIn = q.night_rate + Math.round((q.cleaning_fee || 0) / 2);
      const arr = slotAllInRates.get(q.slot) || [];
      arr.push(allIn);
      slotAllInRates.set(q.slot, arr);
    }
    const slotMedians: Array<{ slot: number; med: number }> = [];
    for (const [slot, arr] of slotAllInRates.entries()) {
      const m = median(arr);
      if (m && m > 0) slotMedians.push({ slot, med: m });
    }
    const outlierSlots = new Set<number>();
    if (slotMedians.length >= 3) {
      const overallMed = median(slotMedians.map((s) => s.med)) || 0;
      if (overallMed > 0) {
        for (const s of slotMedians) {
          if (s.med > overallMed * 1.75) {
            outlierSlots.add(s.slot);
          }
        }
      }
    }

    // Build capacity- & cleaning-parity comp quotes per date (excluding outlier slots)
    const parityQuotesByDate = new Map<string, number[]>();
    for (const q of compQuoteRows) {
      if (outlierSlots.has(q.slot)) continue;
      const compMaxGuests = compGuestsBySlot.get(q.slot) ?? null;
      const capFactor =
        compMaxGuests && compMaxGuests > 0 ? clamp(ourBaseGuests / compMaxGuests, 0.7, 1.15) : 1.0;
      const allInComp = q.night_rate + (q.cleaning_fee || 0) / 2;
      const parityNightly = Math.max(1000, Math.round(allInComp * capFactor - ourAbbCleanFee / 2));
      const arr = parityQuotesByDate.get(q.stay_date) || [];
      arr.push(parityNightly);
      parityQuotesByDate.set(q.stay_date, arr);
    }

    // 6. Signal B: Orphan Gap Fill (1–2n sandwiched gaps within 21 days priced well above floor)
    const gapHits = openRates.filter((r) => {
      if (!orphanDates.has(r.stay_date)) return false;
      const lead = diffDaysIso(todayJst, r.stay_date);
      if (lead < 1 || lead > 21) return false;
      const ours = r.price as number;
      const minGapFloor = p.floor_40 > 0 ? p.floor_40 : Math.max(5000, Math.round(p.clean_cost * 1.25));
      return ours >= minGapFloor * 1.15;
    });

    if (gapHits.length > 0) {
      const dates = gapHits.map((r) => r.stay_date);
      const periodLabel = formatCompactDateRanges(dates);
      const avgOurs = Math.round(gapHits.reduce((a, r) => a + (r.price as number), 0) / gapHits.length);
      const minGapFloor = p.floor_40 > 0 ? p.floor_40 : Math.max(5000, Math.round(p.clean_cost * 1.25));
      const targetPrice = roundTo500(Math.max(minGapFloor, avgOurs * 0.8));
      if (targetPrice <= avgOurs - 1000) {
        const inserted = recordHomeFeedEvent(db, {
          eventType: 'pricing_recommendation',
          dedupKey: `pricing_rec3:${p.code}:gap:${todayJst}`,
          propertyId: p.id,
          payload: {
            propertyCode: p.code,
            propertyName: p.name_en,
            pricingGroupId: groupId,
            pricingSignal: 'gap',
            pricingPeriod: periodLabel,
            pricingStartDate: dates[0],
            pricingEndDate: dates[dates.length - 1],
            pricingCurrentPrice: avgOurs,
            pricingTargetPrice: targetPrice,
            pricingSummary: `Orphan gap · ${periodLabel} (${dates.length}n) · ${fmtYen(avgOurs)} → ${fmtYen(targetPrice)} · Fill vs ¥0`,
          },
        });
        if (inserted) created++;
      }
    }

    // 7. Signal C: Last-Minute Perishability Trim (1–14d out, non-orphan, overpriced or high spoilage risk)
    const lastMinHits: Array<{ date: string; ours: number; target: number; lead: number }> = [];
    for (const r of openRates) {
      if (orphanDates.has(r.stay_date)) continue;
      const lead = diffDaysIso(todayJst, r.stay_date);
      if (lead < 1 || lead > 14) continue;
      const ours = r.price as number;
      if (p.floor_40 > 0 && ours <= p.floor_40 * 1.1) continue;

      const parityList = parityQuotesByDate.get(r.stay_date) || [];
      const parityMed = median(parityList);
      const overpricedVsComp = parityMed !== null && ours >= parityMed * 1.12;
      const imminentSpoilage = lead <= 7 && p.floor_40 > 0 && ours >= p.floor_40 * 1.3;

      if (overpricedVsComp || imminentSpoilage) {
        const rawTarget = parityMed !== null ? Math.min(ours * 0.85, parityMed * 0.95) : ours * 0.85;
        const target = roundTo500(Math.max(p.floor_40, rawTarget));
        if (target <= ours - 1000) {
          lastMinHits.push({ date: r.stay_date, ours, target, lead });
        }
      }
    }

    if (lastMinHits.length >= 2) {
      const dates = lastMinHits.map((x) => x.date);
      const periodLabel = formatCompactDateRanges(dates);
      const avgOurs = Math.round(lastMinHits.reduce((a, x) => a + x.ours, 0) / lastMinHits.length);
      const avgTarget = roundTo500(lastMinHits.reduce((a, x) => a + x.target, 0) / lastMinHits.length);
      const minLead = Math.min(...lastMinHits.map((x) => x.lead));
      if (avgTarget <= avgOurs - 1000) {
        const inserted = recordHomeFeedEvent(db, {
          eventType: 'pricing_recommendation',
          dedupKey: `pricing_rec3:${p.code}:trim:${todayJst}`,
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
            pricingTargetPrice: avgTarget,
            pricingSummary: `Last-min (${minLead}d out) · ${periodLabel} (${dates.length}n) · ${fmtYen(avgOurs)} → ${fmtYen(avgTarget)}`,
          },
        });
        if (inserted) created++;
      }
    }

    // 8. Signal D: Multi-Factor Yield Raise (15–120d out, non-orphan, period-based — focuses on Jan–Mar peak upside)
    const periods = resolvePeriodsForWindow(region, tomorrowJst, HORIZON_DAYS);
    const rateByDate = new Map(openRates.map((r) => [r.stay_date, r.price as number]));

    interface RaiseCandidate {
      periodNum: number;
      periodName: string;
      tier: SeasonTier;
      dates: string[];
      avgOurs: number;
      targetPrice: number;
      occPct: number;
      pickup72hPct: number;
      avgCompBookedPct: number;
      upsideScore: number;
    }

    const raiseCandidates: RaiseCandidate[] = [];

    for (const per of periods) {
      let bookedInPeriod = 0;
      let netPickupInPeriod = 0;
      const eligibleDates: Array<{
        date: string;
        ours: number;
        lead: number;
        parityMed: number | null;
        validQuoteCount: number;
        compBookedRatio: number;
      }> = [];

      let cur = per.startDate;
      let safety = 0;
      while (cur <= per.endDate && safety < 130) {
        if (bookedSet.has(cur)) bookedInPeriod++;
        netPickupInPeriod += netPickupByDate.get(cur) || 0;

        if (openDateSet.has(cur) && !orphanDates.has(cur)) {
          const lead = diffDaysIso(todayJst, cur);
          // Hard ban on raising perishable last-minute inventory (<= 14 days out)
          if (lead >= 15) {
            const ours = rateByDate.get(cur)!;
            const parityList = parityQuotesByDate.get(cur) || [];
            const parityMed = median(parityList);
            const av = availByDate.get(cur);
            const compBookedRatio = av && av.total_comps >= 2 ? av.booked_comps / av.total_comps : 0;
            eligibleDates.push({
              date: cur,
              ours,
              lead,
              parityMed,
              validQuoteCount: parityList.length,
              compBookedRatio,
            });
          }
        }
        cur = addDaysIso(cur, 1);
        safety++;
      }

      if (eligibleDates.length < 2) continue;

      const occPct = Math.round((bookedInPeriod / Math.max(1, per.remainingNights)) * 100);
      const pickup72hPct = Math.round((netPickupInPeriod / Math.max(1, per.remainingNights)) * 1000) / 10;
      const avgLead = Math.round(eligibleDates.reduce((a, x) => a + x.lead, 0) / eligibleDates.length);
      const paceTarget = targetPaceOccPct(avgLead, per.tier);

      const aheadOfPace = occPct >= paceTarget;
      const hotPickup = pickup72hPct >= 5;

      const avgOurs = Math.round(eligibleDates.reduce((a, x) => a + x.ours, 0) / eligibleDates.length);
      const avgCompBookedRatio =
        eligibleDates.reduce((a, x) => a + x.compBookedRatio, 0) / eligibleDates.length;
      const avgCompBookedPct = Math.round(avgCompBookedRatio * 100);

      const multiQuoteDates = eligibleDates.filter((x) => x.validQuoteCount >= 2 && x.parityMed !== null);
      const multiCompMed =
        multiQuoteDates.length >= 2
          ? Math.round(multiQuoteDates.reduce((a, x) => a + (x.parityMed as number), 0) / multiQuoteDates.length)
          : null;

      const compUnderpriced = multiCompMed !== null && avgOurs <= multiCompMed * 0.85;
      const strongCompression = avgCompBookedRatio >= 0.65;

      // Require multi-factor confirmation (never single-comp survivorship bias!)
      let qualified = false;
      if (avgLead < 45) {
        // 15–44d Balanced Mode: require BOTH own demand proof AND market support
        qualified = (aheadOfPace || hotPickup) && (strongCompression || compUnderpriced);
      } else {
        // 45–120d Yield Mode (Jan–Mar peak): strong own pace/pickup OR verified multi-comp compression
        const compConfirmed = strongCompression && compUnderpriced;
        const paceConfirmed = (aheadOfPace || hotPickup) && (multiCompMed === null || avgOurs <= multiCompMed * 0.95);
        qualified = paceConfirmed || compConfirmed;
      }

      if (!qualified) continue;

      // Disciplined step cap: max +25% with verified multi-comp parity, max +15% on own pace alone
      let rawTarget: number;
      if (multiCompMed !== null && multiCompMed > avgOurs) {
        const stepped = avgOurs + (multiCompMed - avgOurs) * 0.4;
        rawTarget = Math.min(avgOurs * 1.25, multiCompMed * 0.95, stepped);
      } else {
        rawTarget = avgOurs * (aheadOfPace && hotPickup ? 1.15 : 1.1);
      }

      const cappedTarget = p.soft_ceiling > 0 ? Math.min(p.soft_ceiling, rawTarget) : rawTarget;
      const targetPrice = roundTo500(Math.max(p.floor_40, cappedTarget));
      if (targetPrice < avgOurs + 1000 || targetPrice < avgOurs * 1.05) continue;

      const tierWeight = per.tier === 'Peak' ? 1.5 : per.tier === 'High' ? 1.25 : 1.0;
      const upsideScore = eligibleDates.length * (targetPrice - avgOurs) * tierWeight;

      raiseCandidates.push({
        periodNum: per.num,
        periodName: per.name,
        tier: per.tier,
        dates: eligibleDates.map((x) => x.date),
        avgOurs,
        targetPrice,
        occPct,
        pickup72hPct,
        avgCompBookedPct,
        upsideScore,
      });
    }

    // Emit the single highest-impact raise opportunity per property (keeps Home crisp & executive)
    if (raiseCandidates.length > 0) {
      raiseCandidates.sort((a, b) => b.upsideScore - a.upsideScore);
      const best = raiseCandidates[0];
      const periodLabel = formatCompactDateRanges(best.dates);
      const reasonParts: string[] = [`Occ ${best.occPct}%`];
      if (best.pickup72hPct > 0) reasonParts.push(`72h +${best.pickup72hPct.toFixed(0)}%`);
      if (best.avgCompBookedPct >= 50) reasonParts.push(`Comps ${best.avgCompBookedPct}% full`);

      const inserted = recordHomeFeedEvent(db, {
        eventType: 'pricing_recommendation',
        dedupKey: `pricing_rec3:${p.code}:raise:p${best.periodNum}:${todayJst}`,
        propertyId: p.id,
        payload: {
          propertyCode: p.code,
          propertyName: p.name_en,
          pricingGroupId: groupId,
          pricingSignal: 'raise',
          pricingPeriod: periodLabel,
          pricingStartDate: best.dates[0],
          pricingEndDate: best.dates[best.dates.length - 1],
          pricingCurrentPrice: best.avgOurs,
          pricingTargetPrice: best.targetPrice,
          pricingSummary: `P${best.periodNum} ${best.periodName} · ${periodLabel} (${best.dates.length}n) · ${fmtYen(best.avgOurs)} → ${fmtYen(best.targetPrice)} · ${reasonParts.join(' · ')}`,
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
    // If legacy v1/v2 pricing_rec items are still open, re-run immediately to upgrade to V3
    const legacyCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM home_feed_items
           WHERE event_type = 'pricing_recommendation'
             AND status = 'open'
             AND (dedup_key LIKE 'pricing_rec:%' OR dedup_key LIKE 'pricing_rec2:%')`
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
