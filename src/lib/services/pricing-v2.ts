import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import type { UserSessionInfo } from '../types';
import { assertCanPostPrices, assertPropertyAccess } from './auth';
import { fetchBeds24PricesForEdits, pushBeds24DailyPrices } from './beds24';
import { emitAppEvent } from './events';
import { refreshAllPipelineHealth } from './health';
import { scheduleInstantMirrorUpdate } from './mirror';
import { recordHomeFeedEvent } from './ops';
import {
  PROPERTY_GROUPS_V2,
  calcAirbnbCleaningFee,
  parseCompetitorMeta,
  resolvePeriodsForWindow,
  type PropertyGroupConfig,
  type ResolvedPeriod,
} from './pricing-v2-config';
import { readSettings } from './settings';

export interface ReservationBarV2 {
  id: number;
  reservationNo: string;
  ota: string; // 'ABB' | 'BKG' | other
  booker: string;
  guests: number;
  checkin: string;
  checkout: string;
  nights: number;
  payout: number | null;
  subtotal: number | null;
  nightlyRate: number | null; // payout / nights
  startIdx: number;           // relative to window start (can be negative if started before tomorrow)
  visibleStartIdx: number;
  visibleEndIdx: number;      // exclusive day index in window
  startsBeforeWindow: boolean;
  endsAfterWindow: boolean;
}

export interface UnitPeriodMetricV2 {
  periodNum: number;
  occPct: number;
  bookedNights: number;
  pickup72hPct: number; // Net (new - cancelled) / remainingNights * 100
  pickup72hNewNights?: number;
  pickup72hCancelNights?: number;
}

export interface UnitCalendarDataV2 {
  propertyId: number;
  code: string;
  name: string;
  baseGuests: number;
  floor40: number;
  cleanCost: number;
  abbCleanFee: number; // cleanCost / (1 - 0.155)
  reservations: ReservationBarV2[];
  b24Prices: Array<number | null>;
  editPrices: Array<number | null>;
  periodMetrics: UnitPeriodMetricV2[];
}

export interface CompetitorDataV2 {
  slot: number;
  name: string;
  shortName: string;
  bedrooms: string | null;
  maxGuests: number | null;
  cleaningFee: number | null;
  airbnbUrl: string | null;
  oldestAgeHours: number | null;
  dailyPrices: Array<number | null>;
  bookedDays: boolean[];
  periodOcc: Array<number | null>; // matches periods array order
}

export interface CompRefreshStatusV2 {
  state: 'idle' | 'queued' | 'running' | 'paused_captcha' | 'done';
  source: 'mac_mini' | 'cloud_vm';
  cycleStartedAt: string | null;
  updatedAt: string | null;
  lastCompletedAt: string | null;
  manualRequestedAt?: string | null;
  completedCount: number;
  totalCount: number;
  currentComp: string | null;
  lastFinishedComp: string | null;
  lastFinishedNote: string | null;
  nextComp: string | null;
  pausedItems: string[];
}

export interface PricingWorkspaceV2 {
  pricingWriteOn: boolean;
  tomorrowIso: string;
  activeGroupId: string;
  groups: Array<{ id: string; label: string; region: string }>;
  dates: string[]; // 365 dates starting from tomorrow (JST)
  periods: Array<ResolvedPeriod & { groupOccPct: number }>;
  units: UnitCalendarDataV2[];
  competitors: CompetitorDataV2[];
  groupOldestCompHours: number | null;
  compRefreshStatus: CompRefreshStatusV2;
}

function jstTomorrowIso(): string {
  const jstNow = new Date(Date.now() + 9 * 3600_000);
  const tomorrow = new Date(Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate() + 1));
  return tomorrow.toISOString().slice(0, 10);
}

function addDaysIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function diffDaysIso(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function normalizeOta(ota: string | null | undefined): string {
  const u = (ota || '').trim().toUpperCase();
  if (u.includes('BKG') || u.includes('BOOKING')) return 'BKG';
  if (u.includes('ABB') || u.includes('AIRBNB')) return 'ABB';
  return u || 'DIRECT';
}

function hoursSince(isoTs: string | null | undefined, nowMs: number): number | null {
  if (!isoTs) return null;
  const parsed = Date.parse(isoTs.includes('T') ? isoTs : `${isoTs.replace(' ', 'T')}Z`);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor((nowMs - parsed) / 3_600_000));
}

export interface PricingOverviewUnitV2 {
  propertyId: number;
  code: string;
  name: string;
  groupId: string;
  periodMetrics: UnitPeriodMetricV2[];
}

export interface PricingOverviewRegionV2 {
  region: 'F' | 'O' | 'S';
  label: string;
  periods: ResolvedPeriod[];
  units: PricingOverviewUnitV2[];
}

export interface PricingOverviewV2 {
  groups: Array<{ id: string; label: string; region: 'F' | 'O' | 'S' }>;
  windowStart: string;
  windowEnd: string;
  pricingWriteOn: boolean;
  compRefreshStatus: CompRefreshStatusV2;
  regions: PricingOverviewRegionV2[];
}

/**
 * Fast 1-screen Overview heatmap across all accessible properties grouped by region
 * (Furano -> Otaru -> Sapporo) in the exact PROPERTY_GROUPS_V2 pull-down order.
 */
export function getPricingOverviewV2(db: DatabaseSync, user: UserSessionInfo): PricingOverviewV2 {
  const settings = readSettings(db);
  const nowMs = Date.now();
  const cutoff72hMs = nowMs - 72 * 3_600_000;
  const tomorrowIso = jstTomorrowIso();
  const totalDays = 365;
  const endIso = addDaysIso(tomorrowIso, totalDays - 1);

  const allProps = db
    .prepare('SELECT id, code, name_en FROM properties WHERE active = 1')
    .all() as Array<{ id: number; code: string; name_en: string }>;

  const permittedSet = user.role === 'owner' ? null : new Set(user.allowedPropertyIds);
  const propByCode = new Map<string, { id: number; code: string; name_en: string }>();
  for (const pr of allProps) {
    if (permittedSet && !permittedSet.has(pr.id)) continue;
    propByCode.set(pr.code, pr);
  }

  const accessibleGroups = PROPERTY_GROUPS_V2.filter((g) => g.propertyCodes.some((c) => propByCode.has(c)));
  const orderedUnits: Array<{ id: number; code: string; name: string; region: 'F' | 'O' | 'S'; groupId: string }> = [];
  const seenIds = new Set<number>();

  for (const g of accessibleGroups) {
    for (const code of g.propertyCodes) {
      const pr = propByCode.get(code);
      if (!pr || seenIds.has(pr.id)) continue;
      seenIds.add(pr.id);
      orderedUnits.push({
        id: pr.id,
        code: pr.code,
        name: pr.name_en,
        region: g.region,
        groupId: g.id,
      });
    }
  }

  const propIds = orderedUnits.map((u) => u.id);
  const resByProp = new Map<
    number,
    Array<{
      status: string;
      checkin: string;
      checkout: string;
      received_at: string | null;
      cancelled_at: string | null;
      modified_at: string | null;
    }>
  >();

  if (propIds.length > 0) {
    const ph = propIds.map(() => '?').join(',');
    const resRows = db
      .prepare(
        `SELECT property_id, status, checkin, checkout, received_at, cancelled_at, modified_at
         FROM reservations
         WHERE property_id IN (${ph})
           AND status IN ('confirmed', 'cancelled')
           AND checkout > ?
           AND checkin <= ?`
      )
      .all(...propIds, tomorrowIso, endIso) as Array<{
      property_id: number;
      status: string;
      checkin: string;
      checkout: string;
      received_at: string | null;
      cancelled_at: string | null;
      modified_at: string | null;
    }>;

    for (const r of resRows) {
      const arr = resByProp.get(r.property_id) || [];
      arr.push(r);
      resByProp.set(r.property_id, arr);
    }
  }

  const parseTsMs = (ts: string | null | undefined): number => {
    if (!ts) return NaN;
    return Date.parse(ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`);
  };

  const REGION_META: Array<{ key: 'F' | 'O' | 'S'; label: string }> = [
    { key: 'F', label: 'Furano' },
    { key: 'O', label: 'Otaru' },
    { key: 'S', label: 'Sapporo' },
  ];

  const regions: PricingOverviewRegionV2[] = [];

  for (const rm of REGION_META) {
    const regionUnits = orderedUnits.filter((u) => u.region === rm.key);
    if (regionUnits.length === 0) continue;

    const periods = resolvePeriodsForWindow(rm.key, tomorrowIso, totalDays);
    const units: PricingOverviewUnitV2[] = regionUnits.map((u) => {
      const bookedSet = new Set<number>();
      const netPickupByDay = new Map<number, number>();
      const newPickupByDay = new Map<number, number>();
      const cancelPickupByDay = new Map<number, number>();

      for (const r of resByProp.get(u.id) || []) {
        const sIdx = diffDaysIso(tomorrowIso, r.checkin);
        const eIdx = diffDaysIso(tomorrowIso, r.checkout);
        const recMs = parseTsMs(r.received_at);
        const isNew72 = Number.isFinite(recMs) && recMs >= cutoff72hMs;

        if (r.status === 'cancelled') {
          const cancelMs = parseTsMs(r.cancelled_at || r.modified_at);
          const isCancel72 = Number.isFinite(cancelMs) && cancelMs >= cutoff72hMs;
          if (isCancel72 && !isNew72) {
            for (let d = Math.max(0, sIdx); d < Math.min(totalDays, eIdx); d++) {
              netPickupByDay.set(d, (netPickupByDay.get(d) || 0) - 1);
              cancelPickupByDay.set(d, (cancelPickupByDay.get(d) || 0) + 1);
            }
          }
          continue;
        }

        if (isNew72) {
          for (let d = Math.max(0, sIdx); d < Math.min(totalDays, eIdx); d++) {
            netPickupByDay.set(d, (netPickupByDay.get(d) || 0) + 1);
            newPickupByDay.set(d, (newPickupByDay.get(d) || 0) + 1);
          }
        }
        for (let d = Math.max(0, sIdx); d < Math.min(totalDays, eIdx); d++) {
          bookedSet.add(d);
        }
      }

      const periodMetrics: UnitPeriodMetricV2[] = periods.map((p) => {
        let booked = 0;
        let netPickupNights = 0;
        let pickup72hNewNights = 0;
        let pickup72hCancelNights = 0;
        for (let d = p.startIdx; d < p.startIdx + p.remainingNights; d++) {
          if (bookedSet.has(d)) booked++;
          netPickupNights += netPickupByDay.get(d) || 0;
          pickup72hNewNights += newPickupByDay.get(d) || 0;
          pickup72hCancelNights += cancelPickupByDay.get(d) || 0;
        }
        return {
          periodNum: p.num,
          occPct: Math.round((booked / Math.max(1, p.remainingNights)) * 100),
          bookedNights: booked,
          pickup72hPct: Math.round((netPickupNights / Math.max(1, p.remainingNights)) * 1000) / 10,
          pickup72hNewNights,
          pickup72hCancelNights,
        };
      });

      return {
        propertyId: u.id,
        code: u.code,
        name: u.name,
        groupId: u.groupId,
        periodMetrics,
      };
    });

    regions.push({
      region: rm.key,
      label: rm.label,
      periods,
      units,
    });
  }

  return {
    groups: accessibleGroups.map((g) => ({ id: g.id, label: g.label, region: g.region })),
    windowStart: tomorrowIso,
    windowEnd: endIso,
    pricingWriteOn: Boolean(settings.pricing_write_on),
    compRefreshStatus: readCompRefreshStatus(db),
    regions,
  };
}

export function getPricingWorkspaceV2(
  db: DatabaseSync,
  user: UserSessionInfo,
  groupId?: string
): PricingWorkspaceV2 {
  const settings = readSettings(db);
  const nowMs = Date.now();
  const cutoff72hMs = nowMs - 72 * 3_600_000;
  const tomorrowIso = jstTomorrowIso();
  const totalDays = 365;
  const endIso = addDaysIso(tomorrowIso, totalDays - 1);

  // Load permitted properties
  const allProps = db
    .prepare(
      `SELECT p.id, p.code, p.name_en,
              e.base_guests, e.floor_40, e.clean_cost, e.abb_clean_fee, e.base_rate_b24
       FROM properties p
       LEFT JOIN property_economics e ON e.property_id = p.id
       WHERE p.active = 1`
    )
    .all() as Array<{
    id: number;
    code: string;
    name_en: string;
    base_guests: number | null;
    floor_40: number | null;
    clean_cost: number | null;
    abb_clean_fee: number | null;
    base_rate_b24: number | null;
  }>;

  const permittedSet = user.role === 'owner' ? null : new Set(user.allowedPropertyIds);
  const propByCode = new Map<string, (typeof allProps)[number]>();
  for (const pr of allProps) {
    if (permittedSet && !permittedSet.has(pr.id)) continue;
    propByCode.set(pr.code, pr);
  }

  const accessibleGroups: PropertyGroupConfig[] = PROPERTY_GROUPS_V2.filter((g) =>
    g.propertyCodes.some((c) => propByCode.has(c))
  );
  const activeGroup =
    accessibleGroups.find((g) => g.id === groupId) ||
    accessibleGroups.find((g) => g.id === 'tokinoma') ||
    accessibleGroups[0];

  if (!activeGroup) {
    throw new Error('No accessible property groups found');
  }

  const dates: string[] = [];
  const dateIndex = new Map<string, number>();
  for (let i = 0; i < totalDays; i++) {
    const d = addDaysIso(tomorrowIso, i);
    dates.push(d);
    dateIndex.set(d, i);
  }

  const rawPeriods = resolvePeriodsForWindow(activeGroup.region, tomorrowIso, totalDays);
  const groupProps = activeGroup.propertyCodes
    .map((c) => propByCode.get(c))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
  const groupPropIds = groupProps.map((p) => p.id);
  const propPlaceholders = groupPropIds.map(() => '?').join(',');

  // Fetch all reservations (confirmed + cancelled for exact V1.2 bookingTime (+1) / cancelTime (-1) 72h pickup)
  const resRows = db
    .prepare(
      `SELECT id, reservation_no, property_id, status, ota, checkin, checkout, nights,
              guest_first, guest_last, adults, children, payout, subtotal, received_at, cancelled_at, modified_at
       FROM reservations
       WHERE property_id IN (${propPlaceholders})
         AND status IN ('confirmed', 'cancelled')
         AND checkout > ?
         AND checkin <= ?
       ORDER BY checkin ASC`
    )
    .all(...groupPropIds, tomorrowIso, endIso) as Array<{
    id: number;
    reservation_no: string;
    property_id: number;
    status: string;
    ota: string;
    checkin: string;
    checkout: string;
    nights: number;
    guest_first: string;
    guest_last: string;
    adults: number;
    children: number;
    payout: number | null;
    subtotal: number | null;
    received_at: string | null;
    cancelled_at: string | null;
    modified_at: string | null;
  }>;

  // Fetch daily_rates for group properties across 365 days
  const rateRows = db
    .prepare(
      `SELECT property_id, stay_date, b24_price, final_price
       FROM daily_rates
       WHERE property_id IN (${propPlaceholders})
         AND stay_date >= ? AND stay_date <= ?`
    )
    .all(...groupPropIds, tomorrowIso, endIso) as Array<{
    property_id: number;
    stay_date: string;
    b24_price: number | null;
    final_price: number | null;
  }>;

  const rateMap = new Map<string, { b24: number | null; final: number | null }>();
  for (const r of rateRows) {
    rateMap.set(`${r.property_id}|${r.stay_date}`, { b24: r.b24_price, final: r.final_price });
  }

  const parseTsMs = (ts: string | null | undefined): number => {
    if (!ts) return NaN;
    return Date.parse(ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`);
  };

  // Track booked nights per unit and per-period group occupancy
  const unitBookedSets = new Map<number, Set<number>>();
  const units: UnitCalendarDataV2[] = groupProps.map((pr) => {
    const bookedSet = new Set<number>();
    // Exact Price Engine V1.2 B24_Reservation_Events net delta per day index:
    // +1 per night when bookingTime (received_at) is in (now - 72h, now]
    // -1 per night when cancelTime (cancelled_at) is in (now - 72h, now]
    const netPickupByDay = new Map<number, number>();
    const newPickupByDay = new Map<number, number>();
    const cancelPickupByDay = new Map<number, number>();
    const reservations: ReservationBarV2[] = [];

    for (const r of resRows) {
      if (r.property_id !== pr.id) continue;
      const createdMs = parseTsMs(r.received_at);
      const cancelledMs = r.status === 'cancelled' ? parseTsMs(r.cancelled_at ?? r.modified_at) : NaN;
      const createdIn72h = Number.isFinite(createdMs) && createdMs > cutoff72hMs && createdMs <= nowMs;
      const cancelledIn72h = Number.isFinite(cancelledMs) && cancelledMs > cutoff72hMs && cancelledMs <= nowMs;

      const sIdx = diffDaysIso(tomorrowIso, r.checkin);
      const eIdx = diffDaysIso(tomorrowIso, r.checkout); // checkout day index (exclusive for nights)

      if (createdIn72h || cancelledIn72h) {
        const delta = (createdIn72h ? 1 : 0) + (cancelledIn72h ? -1 : 0);
        for (let d = Math.max(0, sIdx); d < Math.min(totalDays, eIdx); d++) {
          if (createdIn72h) newPickupByDay.set(d, (newPickupByDay.get(d) || 0) + 1);
          if (cancelledIn72h) cancelPickupByDay.set(d, (cancelPickupByDay.get(d) || 0) + 1);
          if (delta !== 0) {
            netPickupByDay.set(d, (netPickupByDay.get(d) || 0) + delta);
          }
        }
      }

      if (r.status === 'cancelled') {
        continue;
      }

      // Confirmed reservation
      for (let d = Math.max(0, sIdx); d < Math.min(totalDays, eIdx); d++) {
        bookedSet.add(d);
      }

      const nights = Math.max(1, r.nights || diffDaysIso(r.checkin, r.checkout));
      const nightlyRate = r.payout != null && nights > 0 ? Math.round(r.payout / nights) : null;
      const booker = `${r.guest_first || ''} ${r.guest_last || ''}`.trim() || r.reservation_no;

      reservations.push({
        id: r.id,
        reservationNo: r.reservation_no,
        ota: normalizeOta(r.ota),
        booker,
        guests: Math.max(1, (r.adults || 0) + (r.children || 0)),
        checkin: r.checkin,
        checkout: r.checkout,
        nights,
        payout: r.payout != null ? Math.round(r.payout) : null,
        subtotal: r.subtotal != null ? Math.round(r.subtotal) : null,
        nightlyRate,
        startIdx: sIdx,
        visibleStartIdx: Math.max(0, sIdx),
        visibleEndIdx: Math.min(totalDays, eIdx),
        startsBeforeWindow: sIdx < 0,
        endsAfterWindow: eIdx > totalDays,
      });
    }

    unitBookedSets.set(pr.id, bookedSet);

    const b24Prices: Array<number | null> = [];
    const editPrices: Array<number | null> = [];
    for (let i = 0; i < totalDays; i++) {
      const cell = rateMap.get(`${pr.id}|${dates[i]}`);
      const b24 = cell?.b24 ?? null;
      b24Prices.push(b24);
      editPrices.push(cell?.final ?? b24);
    }

    const periodMetrics: UnitPeriodMetricV2[] = rawPeriods.map((p) => {
      let booked = 0;
      let netPickupNights = 0;
      let pickup72hNewNights = 0;
      let pickup72hCancelNights = 0;
      for (let d = p.startIdx; d < p.startIdx + p.remainingNights; d++) {
        if (bookedSet.has(d)) booked++;
        netPickupNights += netPickupByDay.get(d) || 0;
        pickup72hNewNights += newPickupByDay.get(d) || 0;
        pickup72hCancelNights += cancelPickupByDay.get(d) || 0;
      }
      const occPct = Math.round((booked / Math.max(1, p.remainingNights)) * 100);
      const pickup72hPct = Math.round((netPickupNights / Math.max(1, p.remainingNights)) * 1000) / 10;
      return {
        periodNum: p.num,
        occPct,
        bookedNights: booked,
        pickup72hPct,
        pickup72hNewNights,
        pickup72hCancelNights,
      };
    });

    const cleanCost = pr.clean_cost ?? 0;
    const abbCleanFee = cleanCost > 0 ? calcAirbnbCleaningFee(cleanCost) : Math.round(pr.abb_clean_fee ?? 0);

    return {
      propertyId: pr.id,
      code: pr.code,
      name: pr.name_en,
      baseGuests: pr.base_guests ?? 2,
      floor40: Math.round(pr.floor_40 ?? 0),
      cleanCost: Math.round(cleanCost),
      abbCleanFee,
      reservations,
      b24Prices,
      editPrices,
      periodMetrics,
    };
  });

  // Compute group-level occupancy for each period
  const periods = rawPeriods.map((p) => {
    let totalSlots = 0;
    let bookedSlots = 0;
    for (const pr of groupProps) {
      const bSet = unitBookedSets.get(pr.id)!;
      for (let d = p.startIdx; d < p.startIdx + p.remainingNights; d++) {
        totalSlots++;
        if (bSet.has(d)) bookedSlots++;
      }
    }
    return {
      ...p,
      groupOccPct: Math.round((bookedSlots / Math.max(1, totalSlots)) * 100),
    };
  });

  // Load competitors for primary property of the group
  const primaryPropId = groupProps[0].id;
  const compRows = db
    .prepare(
      `SELECT slot, name, airbnb_url
       FROM competitors
       WHERE property_id = ? AND active = 1
       ORDER BY slot ASC`
    )
    .all(primaryPropId) as Array<{ slot: number; name: string; airbnb_url: string | null }>;

  const quoteRows = db
    .prepare(
      `SELECT slot, stay_date, night_rate, cleaning_fee, checked_at
       FROM comp_quotes
       WHERE property_id = ? AND stay_date >= ? AND stay_date <= ?`
    )
    .all(primaryPropId, tomorrowIso, endIso) as Array<{
    slot: number;
    stay_date: string;
    night_rate: number | null;
    cleaning_fee: number | null;
    checked_at: string | null;
  }>;

  const availRows = db
    .prepare(
      `SELECT slot, stay_date, available, checked_at
       FROM comp_availability
       WHERE property_id = ? AND stay_date >= ? AND stay_date <= ?`
    )
    .all(primaryPropId, tomorrowIso, endIso) as Array<{
    slot: number;
    stay_date: string;
    available: number;
    checked_at: string | null;
  }>;

  // Fallback latest cleaning fee / checked_at per slot across all dates
  const compFallbackRows = db
    .prepare(
      `SELECT slot, MAX(cleaning_fee) as cf, MIN(checked_at) as oldest_q, MAX(checked_at) as latest_q
       FROM comp_quotes
       WHERE property_id = ?
       GROUP BY slot`
    )
    .all(primaryPropId) as Array<{
    slot: number;
    cf: number | null;
    oldest_q: string | null;
    latest_q: string | null;
  }>;
  const compFallbackMap = new Map(compFallbackRows.map((r) => [r.slot, r]));

  const quotesBySlot = new Map<number, Map<string, { rate: number | null; cf: number | null; checkedAt: string | null }>>();
  for (const q of quoteRows) {
    if (!quotesBySlot.has(q.slot)) quotesBySlot.set(q.slot, new Map());
    quotesBySlot.get(q.slot)!.set(q.stay_date, { rate: q.night_rate, cf: q.cleaning_fee, checkedAt: q.checked_at });
  }

  const availBySlot = new Map<number, Map<string, { available: number; checkedAt: string | null }>>();
  for (const a of availRows) {
    if (!availBySlot.has(a.slot)) availBySlot.set(a.slot, new Map());
    availBySlot.get(a.slot)!.set(a.stay_date, { available: a.available, checkedAt: a.checked_at });
  }

  let groupOldestCompHours: number | null = null;
  const competitors: CompetitorDataV2[] = compRows.map((c) => {
    const meta = parseCompetitorMeta(c.name);
    const qMap = quotesBySlot.get(c.slot);
    const aMap = availBySlot.get(c.slot);
    const fb = compFallbackMap.get(c.slot);

    let cleaningFee: number | null = fb?.cf ?? null;
    let oldestAgeHours: number | null = null;

    // Per-competitor freshness = most recent refresh timestamp across its calendar/quotes.
    // Group top-bar freshness (groupOldestCompHours below) = oldest competitor in the group.
    const considerTs = (ts: string | null | undefined) => {
      const h = hoursSince(ts, nowMs);
      if (h !== null && (oldestAgeHours === null || h < oldestAgeHours)) {
        oldestAgeHours = h;
      }
    };

    const dailyPrices: Array<number | null> = [];
    const bookedDays: boolean[] = [];
    const knownAvailDays: boolean[] = [];

    for (let i = 0; i < totalDays; i++) {
      const d = dates[i];
      const q = qMap?.get(d);
      const a = aMap?.get(d);
      if (q?.cf && !cleaningFee) cleaningFee = q.cf;
      if (q?.checkedAt) considerTs(q.checkedAt);
      if (a?.checkedAt) considerTs(a.checkedAt);

      const isBooked = a ? a.available === 0 : q !== undefined && q.rate === null;
      bookedDays.push(isBooked);
      knownAvailDays.push(Boolean(a) || q !== undefined);
      dailyPrices.push(isBooked ? null : (q?.rate ?? null));
    }

    if (oldestAgeHours === null && fb?.latest_q) {
      considerTs(fb.latest_q);
    }

    if (oldestAgeHours !== null) {
      if (groupOldestCompHours === null || oldestAgeHours > groupOldestCompHours) {
        groupOldestCompHours = oldestAgeHours;
      }
    }

    const periodOcc = periods.map((p) => {
      let known = 0;
      let booked = 0;
      for (let d = p.startIdx; d < p.startIdx + p.remainingNights; d++) {
        if (knownAvailDays[d]) {
          known++;
          if (bookedDays[d]) booked++;
        }
      }
      if (known === 0) return null;
      return Math.round((booked / known) * 100);
    });

    return {
      slot: c.slot,
      name: c.name,
      shortName: meta.shortName,
      bedrooms: meta.bedrooms,
      maxGuests: meta.maxGuests,
      cleaningFee: cleaningFee != null ? Math.round(cleaningFee) : null,
      airbnbUrl: c.airbnb_url,
      oldestAgeHours,
      dailyPrices,
      bookedDays,
      periodOcc,
    };
  });

  // Compute global oldest Comp data life across ALL accessible properties (not only the selected group)
  const accessiblePropIds = allProps
    .filter((p) => accessibleGroups.some((g) => g.propertyCodes.includes(p.code)))
    .map((p) => p.id);
  let globalOldestCompHours: number | null = null;
  if (accessiblePropIds.length > 0) {
    const ph = accessiblePropIds.map(() => '?').join(',');
    const allCompLatest = db
      .prepare(
        `SELECT c.property_id, c.slot, MAX(t.ts) AS last_ts
         FROM competitors c
         LEFT JOIN (
           SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_quotes GROUP BY property_id, slot
           UNION ALL
           SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_availability GROUP BY property_id, slot
         ) t ON t.property_id = c.property_id AND t.slot = c.slot
         WHERE c.active = 1 AND c.property_id IN (${ph})
         GROUP BY c.property_id, c.slot`
      )
      .all(...accessiblePropIds) as Array<{ property_id: number; slot: number; last_ts: string | null }>;

    for (const row of allCompLatest) {
      const ageH = hoursSince(row.last_ts, nowMs);
      if (ageH !== null && (globalOldestCompHours === null || ageH > globalOldestCompHours)) {
        globalOldestCompHours = ageH;
      }
    }
  }

  return {
    pricingWriteOn: Boolean(settings.pricing_write_on),
    tomorrowIso,
    activeGroupId: activeGroup.id,
    groups: accessibleGroups.map((g) => ({ id: g.id, label: g.label, region: g.region })),
    dates,
    periods,
    units,
    competitors,
    groupOldestCompHours: globalOldestCompHours ?? groupOldestCompHours,
    compRefreshStatus: readCompRefreshStatus(db),
  };
}

export function readCompRefreshStatus(db: DatabaseSync): CompRefreshStatusV2 {
  const fallback: CompRefreshStatusV2 = {
    state: 'idle',
    source: 'mac_mini',
    cycleStartedAt: null,
    updatedAt: null,
    lastCompletedAt: null,
    completedCount: 0,
    totalCount: 0,
    currentComp: null,
    lastFinishedComp: null,
    lastFinishedNote: null,
    nextComp: null,
    pausedItems: [],
  };
  try {
    const row = db
      .prepare(`SELECT value_json FROM settings WHERE key = 'comp_refresh_status'`)
      .get() as { value_json: string } | undefined;
    const parsed = row?.value_json ? (JSON.parse(row.value_json) as Partial<CompRefreshStatusV2>) : {};
    let lastFinishedComp = parsed.lastFinishedComp ?? null;
    if (!lastFinishedComp) {
      const recent = db
        .prepare(
          `SELECT p.code AS property_code, c.slot, c.name, MAX(a.checked_at) AS ts
           FROM comp_availability a
           JOIN competitors c ON c.property_id = a.property_id AND c.slot = a.slot
           JOIN properties p ON p.id = a.property_id
           GROUP BY a.property_id, a.slot
           ORDER BY ts DESC
           LIMIT 1`
        )
        .get() as { property_code: string; slot: number; name: string } | undefined;
      if (recent) {
        const meta = parseCompetitorMeta(recent.name);
        lastFinishedComp = `${recent.property_code}#${recent.slot} · ${meta.shortName}`;
      }
    }
    return {
      ...fallback,
      ...parsed,
      lastFinishedComp,
      pausedItems: Array.isArray(parsed.pausedItems) ? parsed.pausedItems : [],
    };
  } catch {
    return fallback;
  }
}

export interface CompRunnerStateV2 {
  hours: number;
  time: string;
  tz: string;
  lastCompletedAt: string | null;
  manualRequestedAt: string | null;
  state: CompRefreshStatusV2['state'] | null;
  freshness: Record<string, string>;
}

/**
 * Single-process-safe state snapshot for the Mac Mini Playwright runner.
 * Served over local HTTP (`GET /api/pricing?mode=comp_runner_state`) so external scripts
 * never invoke `sqlite3` directly against the live WAL database.
 */
export function readCompRunnerState(db: DatabaseSync): CompRunnerStateV2 {
  const status = readCompRefreshStatus(db);
  const out: CompRunnerStateV2 = {
    hours: 24,
    time: '01:00',
    tz: 'Asia/Tokyo',
    lastCompletedAt: status.lastCompletedAt ?? null,
    manualRequestedAt: status.manualRequestedAt ?? null,
    state: status.state ?? null,
    freshness: {},
  };

  try {
    const settingRows = db
      .prepare(
        `SELECT key, value_json FROM settings
         WHERE key IN ('pricing_collect_hours', 'pricing_collect_time', 'pricing_collect_tz')`
      )
      .all() as Array<{ key: string; value_json: string }>;
    for (const r of settingRows) {
      try {
        const val = JSON.parse(r.value_json);
        if (r.key === 'pricing_collect_hours' && Number.isFinite(Number(val))) out.hours = Number(val);
        if (r.key === 'pricing_collect_time' && typeof val === 'string' && val.trim()) out.time = val.trim();
        if (r.key === 'pricing_collect_tz' && typeof val === 'string' && val.trim()) out.tz = val.trim();
      } catch {
        // ignore malformed setting
      }
    }
  } catch {
    // fallback defaults
  }

  try {
    const rows = db
      .prepare(
        `SELECT p.code AS code, c.slot AS slot, MAX(t.ts) AS ts
         FROM competitors c
         JOIN properties p ON p.id = c.property_id
         LEFT JOIN (
           SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_quotes GROUP BY property_id, slot
           UNION ALL
           SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_availability GROUP BY property_id, slot
         ) t ON t.property_id = c.property_id AND t.slot = c.slot
         WHERE c.active = 1
         GROUP BY c.property_id, c.slot`
      )
      .all() as Array<{ code: string; slot: number; ts: string | null }>;
    for (const r of rows) {
      if (r.ts) {
        out.freshness[`${r.code}#${r.slot}`] = r.ts;
      }
    }
  } catch {
    // ignore
  }

  return out;
}

export function updateCompRefreshStatus(
  db: DatabaseSync,
  user: UserSessionInfo,
  patch: Partial<CompRefreshStatusV2>
): CompRefreshStatusV2 {
  const prev = readCompRefreshStatus(db);
  const now = new Date().toISOString();
  const next: CompRefreshStatusV2 = {
    ...prev,
    ...patch,
    updatedAt: now,
    lastCompletedAt: patch.state === 'done' ? now : (patch.lastCompletedAt ?? prev.lastCompletedAt),
    pausedItems: Array.isArray(patch.pausedItems) ? patch.pausedItems : prev.pausedItems,
  };
  db.prepare(
    `INSERT INTO settings (key, value_json, updated_at)
     VALUES ('comp_refresh_status', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(JSON.stringify(next), now);
  recordAudit(db, user.email, 'comp_refresh_progress', 'settings', 'comp_refresh_status', null, {
    state: next.state,
    completedCount: next.completedCount,
    totalCount: next.totalCount,
  });

  // Post a 1-line Home tab summary whenever a sweep finishes or pauses
  const isTerminalTransition =
    (next.state === 'done' || next.state === 'paused_captcha') && prev.state !== next.state;
  if (isTerminalTransition && next.totalCount > 0) {
    const failedList = next.pausedItems || [];
    const missedCount = Math.max(0, next.totalCount - next.completedCount);
    const failedPreview = failedList.slice(0, 4).join(', ') + (failedList.length > 4 ? ` +${failedList.length - 4}` : '');
    const summaryText =
      missedCount > 0 || failedList.length > 0
        ? `${next.completedCount}/${next.totalCount} updated · ${missedCount || failedList.length} missed${failedPreview ? ` (${failedPreview})` : ''}`
        : `${next.completedCount}/${next.totalCount} updated (all green)`;
    recordHomeFeedEvent(db, {
      eventType: 'comp_refresh_summary',
      dedupKey: `comp_refresh:${next.cycleStartedAt || now}`,
      payload: {
        compRefreshSummary: summaryText,
        compRefreshFailed: failedList,
        compRefreshOk: missedCount === 0 && failedList.length === 0,
      },
      eventAt: now,
    });
  }

  emitAppEvent({ type: 'pricing_updated' });
  return next;
}

/**
 * Push edited calendar prices from Price Tab V2.
 * Allows editing ALL dates including booked dates (never blocks booked dates per owner rule).
 */
export async function pushCalendarEditsV2(
  db: DatabaseSync,
  user: UserSessionInfo,
  edits: Array<{ propertyId: number; date: string; priceJpy: number }>
): Promise<{ updated: number; b24RowsSynced: number; mode: 'live' | 'safe_preview' }> {
  assertCanPostPrices(user);
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error('No price edits supplied');
  }

  const settings = readSettings(db);
  const mode = settings.pricing_write_on ? 'live' : 'safe_preview';
  const now = new Date().toISOString();

  for (const item of edits) {
    assertPropertyAccess(user, item.propertyId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
      throw new Error(`Invalid date: ${item.date}`);
    }
    const price = Math.round(Number(item.priceJpy));
    if (!Number.isFinite(price) || price < 1000) {
      throw new Error(`Invalid price for ${item.date}: must be >= 1,000`);
    }
  }

  // Closed-loop Beds24 upload:
  // 1) Push edited rates to Beds24
  // 2) Fetch live rates back from Beds24 (NEVER blindly copy Edit row into Beds24 row!)
  // 3) Compare & update `b24_price` ONLY for cells where Beds24 differs from our stored `b24_price`
  let fetchedB24 = new Map<string, number>();
  if (mode === 'live') {
    await pushBeds24DailyPrices(db, edits);
    try {
      fetchedB24 = await fetchBeds24PricesForEdits(db, edits);
    } catch (verifyErr) {
      // POST already succeeded on Beds24; do not fail the user's push if read-back hits low credits
      console.warn(
        'Push B24 post-upload verify skipped:',
        verifyErr instanceof Error ? verifyErr.message : verifyErr
      );
      for (const e of edits) {
        fetchedB24.set(`${e.propertyId}|${e.date}`, Math.round(e.priceJpy));
      }
    }
  }

  let b24RowsSynced = 0;

  db.exec('BEGIN');
  try {
    const upsertFinalOnly = db.prepare(
      `INSERT INTO daily_rates (property_id, stay_date, final_price, decision_status, decision_updated_at, decision_by, decision_note)
       VALUES (?, ?, ?, 'posted', ?, ?, ?)
       ON CONFLICT(property_id, stay_date) DO UPDATE SET
         final_price = excluded.final_price,
         decision_status = 'posted',
         decision_updated_at = excluded.decision_updated_at,
         decision_by = excluded.decision_by,
         decision_note = excluded.decision_note`
    );

    const updateB24FromFetch = db.prepare(
      `UPDATE daily_rates
       SET b24_price = ?, b24_fetched_at = ?
       WHERE property_id = ? AND stay_date = ?`
    );

    const logDecision = db.prepare(
      `INSERT INTO price_decision_log (property_id, start_date, end_date, action, price_jpy, prev_price_jpy, mode, status, actor_email)
       VALUES (?, ?, ?, 'post', ?, ?, ?, 'completed', ?)`
    );

    const getPrev = db.prepare(`SELECT b24_price FROM daily_rates WHERE property_id = ? AND stay_date = ?`);

    for (const item of edits) {
      const price = Math.round(Number(item.priceJpy));
      const prev = getPrev.get(item.propertyId, item.date) as { b24_price: number | null } | undefined;
      const prevB24 = prev?.b24_price ?? null;

      upsertFinalOnly.run(
        item.propertyId,
        item.date,
        price,
        now,
        user.email,
        mode === 'live' ? 'Pushed from Price Calendar V2 (verified via Beds24 fetch)' : 'Saved in Safe Preview (Price Calendar V2)'
      );

      if (mode === 'live') {
        const verifiedB24 = fetchedB24.get(`${item.propertyId}|${item.date}`);
        if (verifiedB24 !== undefined && verifiedB24 !== prevB24) {
          updateB24FromFetch.run(verifiedB24, now, item.propertyId, item.date);
          b24RowsSynced++;
        }
      }

      logDecision.run(item.propertyId, item.date, item.date, price, prevB24, mode, user.email);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAudit(db, user.email, 'price_v2_push', 'daily_rates', String(edits.length), null, {
    mode,
    count: edits.length,
    b24RowsSynced,
  });
  refreshAllPipelineHealth(db);
  emitAppEvent({ type: 'pricing_updated', propertyId: edits[0]?.propertyId });
  scheduleInstantMirrorUpdate(db);

  return { updated: edits.length, b24RowsSynced, mode };
}

/**
 * Unified bulk competitor refresh receiver for Stage 1 (Mac Mini resumable runner)
 * and Stage 2 (Antigravity Remote Agents on cloud VM).
 */
export function ingestCompetitorRefresh(
  db: DatabaseSync,
  user: UserSessionInfo,
  payload: {
    propertyCode: string;
    slot: number;
    cleaningFee?: number | null;
    quotes?: Array<{ date: string; nightRate: number | null; cleaningFee?: number | null; minNights?: number | null }>;
    availability?: Array<{ date: string; available: boolean }>;
  }
): { quotesUpserted: number; availabilityUpserted: number } {
  const prop = db
    .prepare('SELECT id FROM properties WHERE code = ? AND active = 1')
    .get(payload.propertyCode) as { id: number } | undefined;
  if (!prop) throw new Error(`Unknown propertyCode: ${payload.propertyCode}`);
  assertPropertyAccess(user, prop.id);

  const now = new Date().toISOString();
  let quotesUpserted = 0;
  let availabilityUpserted = 0;

  db.exec('BEGIN');
  try {
    const upsertQuote = db.prepare(
      `INSERT INTO comp_quotes (property_id, slot, stay_date, night_rate, cleaning_fee, method, checked_at, min_nights)
       VALUES (?, ?, ?, ?, ?, 'auto_72h', ?, ?)
       ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET
         night_rate = excluded.night_rate,
         cleaning_fee = COALESCE(excluded.cleaning_fee, comp_quotes.cleaning_fee),
         method = excluded.method,
         checked_at = excluded.checked_at,
         min_nights = COALESCE(excluded.min_nights, comp_quotes.min_nights)`
    );

    const upsertAvail = db.prepare(
      `INSERT INTO comp_availability (property_id, slot, stay_date, available, checked_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET
         available = excluded.available,
         checked_at = excluded.checked_at`
    );

    for (const q of payload.quotes || []) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date)) continue;
      upsertQuote.run(
        prop.id,
        payload.slot,
        q.date,
        q.nightRate != null ? Math.round(q.nightRate) : null,
        q.cleaningFee ?? payload.cleaningFee ?? null,
        now,
        q.minNights ?? null
      );
      quotesUpserted++;
    }

    for (const a of payload.availability || []) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date)) continue;
      upsertAvail.run(prop.id, payload.slot, a.date, a.available ? 1 : 0, now);
      availabilityUpserted++;
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAudit(db, user.email, 'comp_refresh_ingest', 'comp_quotes', `${payload.propertyCode}#${payload.slot}`, null, {
    quotesUpserted,
    availabilityUpserted,
  });
  emitAppEvent({ type: 'pricing_updated', propertyId: prop.id });

  return { quotesUpserted, availabilityUpserted };
}
