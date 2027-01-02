import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import type { UserSessionInfo } from '../types';
import { assertCanPostPrices, assertOwner, assertPropertyAccess } from './auth';
import { emitAppEvent } from './events';
import { refreshAllPipelineHealth } from './health';
import { scheduleInstantMirrorUpdate } from './mirror';
import { readSettings } from './settings';

export interface PropertyEconomicsRecord {
  property_id: number;
  code: string;
  name_en: string;
  region: string;
  profile: string;
  capacity: number;
  base_guests: number;
  base_rate_b24: number;
  proposed_base_rate: number;
  extra_guest_fee: number;
  abb_clean_fee: number;
  bkg_clean_fee: number;
  clean_cost: number;
  clean_cost_note: string | null;
  mgmt_fee_pct: number;
  mgmt_fee_note: string | null;
  utilities_per_night: number;
  abb_fee_pct: number;
  bkg_fee_pct: number;
  floor_40: number;
  floor_50: number;
  soft_ceiling: number;
  period_sensitivity: number;
  fixed_monthly_cost: number;
  updated_at: string;
}

export interface ReviewQueueWindow {
  id: string;
  propertyId: number;
  unit: string;
  region: string;
  startDate: string;
  endDate: string;
  nights: number;
  periodName: string;
  currentB24: number | null;
  compMedian: number | null;
  compAgeDays: number | null;
  suggestedPrice: number;
  autoPrice: number | null;
  floor40: number;
  softCeiling: number;
  deltaPct: number | null;
  revenueImpactJpy: number;
  estMarginPct: number | null;
  source: string;
  comment: string;
  explanation: string;
  flags: string[];
  decisionStatus: string;
}

export interface CalendarCell {
  date: string;
  b24: number | null;
  ai: number | null;
  final: number | null;
  compMedian: number | null;
  floor40: number;
  booked: boolean;
  stayLabel: string | null;
  stayRef: string | null;
  decisionStatus: string;
  belowFloor: boolean;
}

export interface HeatmapMonthCell {
  month: string; // YYYY-MM
  label: string;
  totalNights: number;
  bookedNights: number;
  closedNights: number;
  occPct: number;
  pickup72hNights: number;
  avgB24: number | null;
  avgComp: number | null;
  vsCompPct: number | null;
  yoyOccPct: number | null;
}

export interface DatePricingDetail {
  propertyId: number;
  unit: string;
  region: string;
  date: string;
  periodName: string | null;
  b24Price: number | null;
  aiPrice: number | null;
  autoPrice: number | null;
  finalPrice: number | null;
  baseXIndex: number | null;
  compMedian: number | null;
  floor40: number;
  floor50: number;
  softCeiling: number;
  decisionStatus: string;
  comment: string | null;
  explanation: string | null;
  bookedStay: {
    reservationNo: string;
    guestName: string;
    ota: string;
    guests: number;
    checkin: string;
    checkout: string;
    nightlyAvg: number | null;
  } | null;
  comps: Array<{
    slot: number;
    name: string;
    airbnbUrl: string | null;
    bookingUrl: string | null;
    nightRate: number | null;
    cleaningFee: number | null;
    checkedAt: string | null;
    method: string | null;
  }>;
  yoy: {
    samePeriodAdr: number | null;
    samePeriodBookings: number;
    note: string;
  };
  recentDecisions: Array<{
    action: string;
    price_jpy: number | null;
    mode: string;
    status: string;
    actor_email: string;
    created_at: string;
  }>;
}

function roundTo100(val: number): number {
  return Math.round(val / 100) * 100;
}

function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function diffDaysIso(a: string, b: string): number {
  const [ya, ma, da] = a.split('-').map(Number);
  const [yb, mb, db] = b.split('-').map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}

function cleanJsonComment(raw: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const arr = JSON.parse(trimmed) as unknown[];
      if (Array.isArray(arr)) return arr.map((x) => String(x)).join(' ').trim();
    } catch {
      // fall through
    }
  }
  return trimmed.replace(/^\[?"?|"?\]?$/g, '').replace(/\\"/g, '"').trim();
}

function shortComment(raw: string | null): string {
  const cleaned = cleanJsonComment(raw)
    .replace(/;\s*sources\s+[^.;]+/gi, '')
    .replace(/\bmedian\s+(\d{4,6})\b/gi, (_m, n) => `median ¥${Number(n).toLocaleString()}`)
    .trim();
  if (!cleaned) return 'Review suggested rate against market median and active 40% floor.';
  const words = cleaned.split(/\s+/);
  if (words.length <= 20) return cleaned;
  return `${words.slice(0, 20).join(' ')}…`;
}

function getPermittedProperties(db: DatabaseSync, user: UserSessionInfo): PropertyEconomicsRecord[] {
  const where =
    user.role === 'owner'
      ? 'p.active = 1'
      : user.allowedPropertyIds.length
        ? `p.active = 1 AND p.id IN (${user.allowedPropertyIds.map(() => '?').join(',')})`
        : '1 = 0';
  const params = user.role === 'owner' ? [] : user.allowedPropertyIds;

  return db
    .prepare(
      `SELECT p.id AS property_id, p.code, p.name_en, p.region,
              COALESCE(e.profile, 'Room') AS profile,
              COALESCE(e.capacity, 4) AS capacity,
              COALESCE(e.base_guests, 2) AS base_guests,
              COALESCE(e.base_rate_b24, 15000) AS base_rate_b24,
              COALESCE(e.proposed_base_rate, 15000) AS proposed_base_rate,
              COALESCE(e.extra_guest_fee, 0) AS extra_guest_fee,
              COALESCE(e.abb_clean_fee, 0) AS abb_clean_fee,
              COALESCE(e.bkg_clean_fee, 0) AS bkg_clean_fee,
              COALESCE(e.clean_cost, 0) AS clean_cost,
              e.clean_cost_note,
              COALESCE(e.mgmt_fee_pct, 0) AS mgmt_fee_pct,
              e.mgmt_fee_note,
              COALESCE(e.utilities_per_night, 0) AS utilities_per_night,
              COALESCE(e.abb_fee_pct, 15.5) AS abb_fee_pct,
              COALESCE(e.bkg_fee_pct, 14.3) AS bkg_fee_pct,
              COALESCE(e.floor_40, 5000) AS floor_40,
              COALESCE(e.floor_50, 6500) AS floor_50,
              COALESCE(e.soft_ceiling, 80000) AS soft_ceiling,
              COALESCE(e.period_sensitivity, 1.0) AS period_sensitivity,
              COALESCE(e.fixed_monthly_cost, 0) AS fixed_monthly_cost,
              COALESCE(e.updated_at, p.updated_at) AS updated_at
       FROM properties p
       LEFT JOIN property_economics e ON e.property_id = p.id
       WHERE ${where}
       ORDER BY CASE p.region WHEN 'Furano' THEN 0 WHEN 'Otaru' THEN 1 ELSE 2 END, p.name_en`
    )
    .all(...params) as unknown as PropertyEconomicsRecord[];
}

export function getPropertyEconomicsList(db: DatabaseSync, user: UserSessionInfo): PropertyEconomicsRecord[] {
  return getPermittedProperties(db, user);
}

/**
 * Single Source of Truth: updating costs/floors in Properties immediately updates
 * `property_economics`, syncs `act_clean` & `mgmt_fee_pct` into `properties.variables_json`,
 * refreshes Pricing guardrails, and emits an SSE update so Reports & Messages reflect it instantly.
 */
export function updatePropertyEconomics(
  db: DatabaseSync,
  user: UserSessionInfo,
  propertyId: number,
  patch: Partial<{
    capacity: number;
    base_guests: number;
    base_rate_b24: number;
    extra_guest_fee: number;
    clean_cost: number;
    mgmt_fee_pct: number;
    utilities_per_night: number;
    floor_40: number;
    floor_50: number;
    soft_ceiling: number;
    fixed_monthly_cost: number;
    recalc_floors: boolean;
  }>
): PropertyEconomicsRecord {
  assertOwner(user);
  assertPropertyAccess(user, propertyId);
  const existing = getPermittedProperties(db, user).find((p) => p.property_id === propertyId);
  if (!existing) throw new Error('Property not found');

  const cleanCost = patch.clean_cost !== undefined ? Math.max(0, Math.round(patch.clean_cost)) : existing.clean_cost;
  const mgmtPct = patch.mgmt_fee_pct !== undefined ? Math.max(0, Math.min(50, Number(patch.mgmt_fee_pct))) : existing.mgmt_fee_pct;
  const utilNight = patch.utilities_per_night !== undefined ? Math.max(0, Math.round(patch.utilities_per_night)) : existing.utilities_per_night;
  const fixedMonthly = patch.fixed_monthly_cost !== undefined ? Math.max(0, Math.round(patch.fixed_monthly_cost)) : existing.fixed_monthly_cost;

  // Deterministic 40% / 50% margin floor recalculation when owner opts in or costs change without manual floor override
  let floor40 = patch.floor_40 !== undefined ? roundTo100(Math.max(1000, patch.floor_40)) : existing.floor_40;
  let floor50 = patch.floor_50 !== undefined ? roundTo100(Math.max(1000, patch.floor_50)) : existing.floor_50;
  if (patch.recalc_floors) {
    const otaPct = Math.max(existing.abb_fee_pct, existing.bkg_fee_pct) / 100;
    const mgmtFrac = mgmtPct / 100;
    const denom40 = Math.max(0.15, 1 - otaPct - mgmtFrac - 0.4);
    const denom50 = Math.max(0.1, 1 - otaPct - mgmtFrac - 0.5);
    floor40 = Math.max(3000, roundTo100(utilNight / denom40));
    floor50 = Math.max(floor40 + 500, roundTo100(utilNight / denom50));
  }

  const ceiling = patch.soft_ceiling !== undefined ? roundTo100(Math.max(floor40 + 1000, patch.soft_ceiling)) : existing.soft_ceiling;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO property_economics (
       property_id, profile, capacity, base_guests, base_rate_b24, proposed_base_rate,
       extra_guest_fee, abb_clean_fee, bkg_clean_fee, clean_cost, mgmt_fee_pct,
       utilities_per_night, abb_fee_pct, bkg_fee_pct, floor_40, floor_50, soft_ceiling,
       fixed_monthly_cost, updated_by, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(property_id) DO UPDATE SET
       capacity = excluded.capacity,
       base_guests = excluded.base_guests,
       base_rate_b24 = excluded.base_rate_b24,
       extra_guest_fee = excluded.extra_guest_fee,
       clean_cost = excluded.clean_cost,
       mgmt_fee_pct = excluded.mgmt_fee_pct,
       utilities_per_night = excluded.utilities_per_night,
       floor_40 = excluded.floor_40,
       floor_50 = excluded.floor_50,
       soft_ceiling = excluded.soft_ceiling,
       fixed_monthly_cost = excluded.fixed_monthly_cost,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(
    propertyId,
    existing.profile,
    patch.capacity ?? existing.capacity,
    patch.base_guests ?? existing.base_guests,
    patch.base_rate_b24 ?? existing.base_rate_b24,
    existing.proposed_base_rate,
    patch.extra_guest_fee ?? existing.extra_guest_fee,
    existing.abb_clean_fee,
    existing.bkg_clean_fee,
    cleanCost,
    mgmtPct,
    utilNight,
    existing.abb_fee_pct,
    existing.bkg_fee_pct,
    floor40,
    floor50,
    ceiling,
    fixedMonthly,
    user.email,
    now
  );

  // Sync act_clean & mgmt_fee_pct back into properties.variables_json so Messages & M_Var stay 100% consistent!
  const propRow = db.prepare('SELECT variables_json FROM properties WHERE id = ?').get(propertyId) as {
    variables_json: string;
  };
  let vars: Record<string, string> = {};
  try {
    vars = JSON.parse(propRow?.variables_json || '{}');
  } catch {
    vars = {};
  }
  vars.act_clean = String(cleanCost);
  vars.mgmt_fee_pct = String(mgmtPct);
  db.prepare('UPDATE properties SET variables_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(vars),
    now,
    propertyId
  );

  recordAudit(db, user.email, 'property_economics.update', 'property', propertyId, existing, {
    cleanCost,
    mgmtPct,
    utilNight,
    floor40,
    floor50,
    ceiling,
    fixedMonthly,
  });

  refreshAllPipelineHealth(db);
  emitAppEvent({ type: 'pricing_updated', propertyId });
  scheduleInstantMirrorUpdate(db);

  return getPermittedProperties(db, user).find((p) => p.property_id === propertyId)!;
}

export function getPricingWorkspace(
  db: DatabaseSync,
  user: UserSessionInfo,
  opts: { startDate?: string; calendarDays?: number; region?: string } = {}
) {
  const settings = readSettings(db);
  const units = getPermittedProperties(db, user).filter((u) => !opts.region || opts.region === 'All' || u.region === opts.region);
  const unitMap = new Map(units.map((u) => [u.property_id, u]));
  const unitIds = units.map((u) => u.property_id);

  const todayIso = new Date().toISOString().slice(0, 10);
  const startDate = opts.startDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.startDate) ? opts.startDate : todayIso;
  const calDays = Math.min(180, Math.max(14, opts.calendarDays || 30));
  const calEnd = addDaysIso(startDate, calDays - 1);
  const queueHorizonEnd = addDaysIso(todayIso, 180);

  if (unitIds.length === 0) {
    return {
      pricingWriteOn: settings.pricing_write_on,
      today: todayIso,
      units: [],
      reviewQueue: [],
      calendarDates: [],
      calendarRows: [],
      heatmapMonths: [],
      heatmapRows: [],
      stats: { pendingWindows: 0, belowFloorNights: 0, staleCompUnits: 0, avgPortfolioOcc30d: 0 },
    };
  }

  const ph = unitIds.map(() => '?').join(',');

  // Fetch active confirmed bookings to mark Booked dates & build stay labels + 72h pickup
  const bookings = db
    .prepare(
      `SELECT property_id, reservation_no, beds24_ref, checkin, checkout, nights,
              guest_first, guest_last, COALESCE(act_ttl, adults + children) AS guests,
              subtotal, received_at, modified_at
       FROM reservations
       WHERE status = 'confirmed' AND property_id IN (${ph}) AND checkout > ?`
    )
    .all(...unitIds, todayIso) as Array<{
    property_id: number;
    reservation_no: string;
    beds24_ref: string;
    checkin: string;
    checkout: string;
    nights: number;
    guest_first: string;
    guest_last: string;
    guests: number;
    subtotal: number | null;
    received_at: string | null;
    modified_at: string | null;
  }>;

  // Map propertyId|date -> stay label
  const bookedMap = new Map<string, { label: string; ref: string; pickup72h: boolean }>();
  const cutoff72h = Date.now() - 72 * 3_600_000;
  for (const b of bookings) {
    const recMs = Date.parse(b.received_at || b.modified_at || '');
    const isRecent = Number.isFinite(recMs) && recMs >= cutoff72h;
    const nightly = b.subtotal && b.nights > 0 ? Math.round(b.subtotal / b.nights) : null;
    const nightlyShort = nightly ? `¥${(nightly / 1000).toFixed(nightly >= 10000 ? 0 : 1)}k` : '';
    const last = (b.guest_last || b.guest_first || 'Guest').slice(0, 10);
    const label = `${b.guests}G${nightlyShort ? ` · ${nightlyShort}` : ''} · ${last}`;
    let cur = b.checkin;
    let safety = 0;
    while (cur < b.checkout && safety < 120) {
      bookedMap.set(`${b.property_id}|${cur}`, { label, ref: b.reservation_no || b.beds24_ref, pickup72h: isRecent });
      cur = addDaysIso(cur, 1);
      safety++;
    }
  }

  // Fetch daily rates for review queue (180d) & heatmap (365d)
  const rates = db
    .prepare(
      `SELECT property_id, stay_date, period_name, b24_price, rooms_avail, comp_median,
              comp_checked_at, auto_price, ai_price, ai_comment, ai_source, final_price,
              decision_status, explanation
       FROM daily_rates
       WHERE property_id IN (${ph}) AND stay_date >= ?
       ORDER BY property_id, stay_date ASC`
    )
    .all(...unitIds, todayIso) as Array<{
    property_id: number;
    stay_date: string;
    period_name: string | null;
    b24_price: number | null;
    rooms_avail: number | null;
    comp_median: number | null;
    comp_checked_at: string | null;
    auto_price: number | null;
    ai_price: number | null;
    ai_comment: string | null;
    ai_source: string | null;
    final_price: number | null;
    decision_status: string;
    explanation: string | null;
  }>;

  const rateLookup = new Map<string, (typeof rates)[number]>();
  for (const r of rates) rateLookup.set(`${r.property_id}|${r.stay_date}`, r);

  // Build Review Queue: group contiguous unbooked dates with actionable price changes (or below-floor warnings)
  const reviewQueue: ReviewQueueWindow[] = [];
  let belowFloorNights = 0;
  const nowMs = Date.now();

  for (const unit of units) {
    const unitRates = rates.filter(
      (r) => r.property_id === unit.property_id && r.stay_date >= todayIso && r.stay_date <= queueHorizonEnd
    );

    let bucket: (typeof unitRates) = [];
    const flushBucket = () => {
      if (!bucket.length) return;
      const first = bucket[0];
      const last = bucket[bucket.length - 1];
      const curPrice = first.b24_price;
      const rawSuggested = first.ai_price ?? first.auto_price ?? curPrice ?? unit.floor_40;
      const suggested = Math.max(unit.floor_40, roundTo100(rawSuggested));
      const deltaPct = curPrice && curPrice > 0 ? Math.round(((suggested - curPrice) / curPrice) * 100) : null;
      const revenueImpactJpy = curPrice !== null ? (suggested - curPrice) * bucket.length : 0;
      const netRateFactor = Math.max(0.15, 1 - (unit.abb_fee_pct + unit.mgmt_fee_pct) / 100);
      const estMarginPct = suggested > 0 ? Math.round(((suggested * netRateFactor - unit.utilities_per_night) / suggested) * 100) : null;

      let compAgeDays: number | null = null;
      if (first.comp_checked_at) {
        const ts = Date.parse(first.comp_checked_at);
        if (Number.isFinite(ts)) compAgeDays = Math.max(0, Math.floor((nowMs - ts) / 86_400_000));
      }

      const flags: string[] = [];
      if (curPrice !== null && curPrice < unit.floor_40) flags.push('BELOW_FLOOR');
      if (deltaPct !== null && Math.abs(deltaPct) >= 25) flags.push('CAP_25%');
      if (compAgeDays !== null && compAgeDays > 7) flags.push('STALE_COMP');
      if (first.decision_status === 'check') flags.push('VERIFY_UPLOAD');

      reviewQueue.push({
        id: `${unit.property_id}:${first.stay_date}:${last.stay_date}`,
        propertyId: unit.property_id,
        unit: unit.name_en,
        region: unit.region,
        startDate: first.stay_date,
        endDate: last.stay_date,
        nights: bucket.length,
        periodName: first.period_name || 'Standard',
        currentB24: curPrice,
        compMedian: first.comp_median,
        compAgeDays,
        suggestedPrice: suggested,
        autoPrice: first.auto_price,
        floor40: unit.floor_40,
        softCeiling: unit.soft_ceiling,
        deltaPct,
        revenueImpactJpy,
        estMarginPct,
        source: first.ai_source || (first.ai_price ? 'AI-Suggest' : 'Auto-Suggest'),
        comment: shortComment(first.ai_comment || first.explanation),
        explanation: first.explanation || first.ai_comment || 'Calculated from matched comparable median and active 40% floor.',
        flags,
        decisionStatus: first.decision_status,
      });
      bucket = [];
    };

    for (const r of unitRates) {
      const isBooked = bookedMap.has(`${unit.property_id}|${r.stay_date}`) || r.rooms_avail === 0;
      if (isBooked) {
        flushBucket();
        continue;
      }
      if (r.b24_price !== null && r.b24_price < unit.floor_40) belowFloorNights++;
      if (r.decision_status === 'posted' || r.decision_status === 'kept') {
        flushBucket();
        continue;
      }
      const target = Math.max(unit.floor_40, roundTo100(r.ai_price ?? r.auto_price ?? r.b24_price ?? 0));
      const diff = r.b24_price !== null ? Math.abs(target - r.b24_price) : 0;
      const isActionable =
        r.decision_status === 'check' ||
        (r.b24_price !== null && r.b24_price < unit.floor_40) ||
        (target > 0 && diff >= 300);

      if (!isActionable) {
        flushBucket();
        continue;
      }

      if (bucket.length > 0) {
        const prev = bucket[bucket.length - 1];
        const prevTarget = Math.max(unit.floor_40, roundTo100(prev.ai_price ?? prev.auto_price ?? prev.b24_price ?? 0));
        const contiguous = diffDaysIso(prev.stay_date, r.stay_date) === 1;
        const sameBand = prev.b24_price === r.b24_price && prevTarget === target && bucket.length < 14;
        if (!contiguous || !sameBand) flushBucket();
      }
      bucket.push(r);
    }
    flushBucket();
  }

  // Sort review queue: urgent (verify/below floor) first, then highest ¥ revenue impact so owner makes highest-value decisions in seconds!
  reviewQueue.sort((a, b) => {
    const aUrg = a.flags.includes('VERIFY_UPLOAD') ? 0 : a.flags.includes('BELOW_FLOOR') ? 1 : 2;
    const bUrg = b.flags.includes('VERIFY_UPLOAD') ? 0 : b.flags.includes('BELOW_FLOOR') ? 1 : 2;
    if (aUrg !== bUrg) return aUrg - bUrg;
    const aImp = Math.abs(a.revenueImpactJpy);
    const bImp = Math.abs(b.revenueImpactJpy);
    if (bImp !== aImp) return bImp - aImp;
    return a.startDate.localeCompare(b.startDate);
  });

  const totalPotentialUpsideJpy = reviewQueue.reduce((s, w) => s + Math.max(0, w.revenueImpactJpy), 0);

  // Build Calendar Grid (startDate .. calEnd)
  const calendarDates: string[] = [];
  for (let i = 0; i < calDays; i++) calendarDates.push(addDaysIso(startDate, i));

  const calendarRows = units.map((u) => {
    const cells: CalendarCell[] = calendarDates.map((d) => {
      const r = rateLookup.get(`${u.property_id}|${d}`);
      const bk = bookedMap.get(`${u.property_id}|${d}`);
      const b24 = r?.b24_price ?? null;
      const ai = r?.ai_price ?? r?.auto_price ?? null;
      return {
        date: d,
        b24,
        ai,
        final: r?.final_price ?? null,
        compMedian: r?.comp_median ?? null,
        floor40: u.floor_40,
        booked: Boolean(bk) || r?.rooms_avail === 0,
        stayLabel: bk?.label || (r?.rooms_avail === 0 ? 'Blocked / Booked' : null),
        stayRef: bk?.ref || null,
        decisionStatus: r?.decision_status || 'pending',
        belowFloor: !bk && r?.rooms_avail !== 0 && b24 !== null && b24 < u.floor_40,
      };
    });
    return {
      propertyId: u.property_id,
      unit: u.name_en,
      region: u.region,
      floor40: u.floor_40,
      cells,
    };
  });

  // Build 12-Month Heatmap & Pace (Units × next 12 months)
  const [ty, tm] = todayIso.split('-').map(Number);
  const heatmapMonths: Array<{ month: string; label: string; start: string; end: string; days: number }> = [];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let offset = 0; offset < 12; offset++) {
    const dt = new Date(Date.UTC(ty, tm - 1 + offset, 1));
    const nextDt = new Date(Date.UTC(ty, tm + offset, 1));
    const ym = dt.toISOString().slice(0, 7);
    const days = Math.round((nextDt.getTime() - dt.getTime()) / 86_400_000);
    heatmapMonths.push({
      month: ym,
      label: `${monthNames[dt.getUTCMonth()]} ${String(dt.getUTCFullYear()).slice(2)}`,
      start: dt.toISOString().slice(0, 10),
      end: nextDt.toISOString().slice(0, 10),
      days,
    });
  }

  let occ30Booked = 0;
  let occ30Total = units.length * 30;
  const end30 = addDaysIso(todayIso, 30);

  const heatmapRows = units.map((u) => {
    const months: HeatmapMonthCell[] = heatmapMonths.map((m) => {
      let bookedNights = 0;
      let closedNights = 0;
      let pickup72hNights = 0;
      let b24Sum = 0;
      let b24Cnt = 0;
      let compSum = 0;
      let compCnt = 0;

      for (let i = 0; i < m.days; i++) {
        const d = addDaysIso(m.start, i);
        const bk = bookedMap.get(`${u.property_id}|${d}`);
        const r = rateLookup.get(`${u.property_id}|${d}`);
        if (bk) {
          bookedNights++;
          if (bk.pickup72h) pickup72hNights++;
          if (d >= todayIso && d < end30) occ30Booked++;
        } else if (r?.rooms_avail === 0) {
          closedNights++;
        }
        if (r?.b24_price) {
          b24Sum += r.b24_price;
          b24Cnt++;
        }
        if (r?.comp_median) {
          compSum += r.comp_median;
          compCnt++;
        }
      }
      const avgB24 = b24Cnt ? Math.round(b24Sum / b24Cnt) : null;
      const avgComp = compCnt ? Math.round(compSum / compCnt) : null;
      const vsCompPct = avgB24 && avgComp ? Math.round(((avgB24 - avgComp) / avgComp) * 100) : null;

      return {
        month: m.month,
        label: m.label,
        totalNights: m.days,
        bookedNights,
        closedNights,
        occPct: Math.round((bookedNights / m.days) * 100),
        pickup72hNights,
        avgB24,
        avgComp,
        vsCompPct,
        yoyOccPct: null,
      };
    });

    return {
      propertyId: u.property_id,
      unit: u.name_en,
      region: u.region,
      floor40: u.floor_40,
      months,
    };
  });

  // Stale comp unit count
  const compHealthRow = db
    .prepare(`SELECT error_details_json FROM pipeline_health WHERE pipeline_key = 'comp_collector'`)
    .get() as { error_details_json?: string } | undefined;
  let staleCompUnits = 0;
  try {
    staleCompUnits = (JSON.parse(compHealthRow?.error_details_json || '[]') as unknown[]).length;
  } catch {
    staleCompUnits = 0;
  }

  return {
    pricingWriteOn: settings.pricing_write_on,
    today: todayIso,
    units,
    reviewQueue: reviewQueue.slice(0, 120),
    calendarDates,
    calendarRows,
    heatmapMonths: heatmapMonths.map((m) => ({ month: m.month, label: m.label, start: m.start })),
    heatmapRows,
    stats: {
      pendingWindows: reviewQueue.length,
      belowFloorNights,
      staleCompUnits,
      avgPortfolioOcc30d: occ30Total > 0 ? Math.round((occ30Booked / occ30Total) * 100) : 0,
      totalPotentialUpsideJpy,
    },
  };
}

export function getDatePricingDetail(
  db: DatabaseSync,
  user: UserSessionInfo,
  propertyId: number,
  stayDate: string
): DatePricingDetail {
  assertPropertyAccess(user, propertyId);
  const unit = getPermittedProperties(db, user).find((u) => u.property_id === propertyId);
  if (!unit) throw new Error('Property not found');

  const rate = db
    .prepare(
      `SELECT * FROM daily_rates WHERE property_id = ? AND stay_date = ?`
    )
    .get(propertyId, stayDate) as Record<string, unknown> | undefined;

  const stay = db
    .prepare(
      `SELECT reservation_no, guest_first, guest_last, ota, COALESCE(act_ttl, adults + children) AS guests,
              checkin, checkout, nights, subtotal
       FROM reservations
       WHERE property_id = ? AND status = 'confirmed' AND checkin <= ? AND checkout > ?
       LIMIT 1`
    )
    .get(propertyId, stayDate, stayDate) as
    | {
        reservation_no: string;
        guest_first: string;
        guest_last: string;
        ota: string;
        guests: number;
        checkin: string;
        checkout: string;
        nights: number;
        subtotal: number | null;
      }
    | undefined;

  // Fetch configured competitors + nearest quote for this date (within ±7 days if exact date absent)
  const compList = db
    .prepare(
      `SELECT slot, name, airbnb_url, booking_url FROM competitors WHERE property_id = ? AND active = 1 ORDER BY slot`
    )
    .all(propertyId) as Array<{ slot: number; name: string; airbnb_url: string | null; booking_url: string | null }>;

  const comps = compList.map((c) => {
    const q = db
      .prepare(
        `SELECT night_rate, cleaning_fee, checked_at, method, stay_date
         FROM comp_quotes
         WHERE property_id = ? AND slot = ? AND stay_date BETWEEN date(?, '-14 days') AND date(?, '+14 days')
         ORDER BY ABS(julianday(stay_date) - julianday(?)) ASC
         LIMIT 1`
      )
      .get(propertyId, c.slot, stayDate, stayDate, stayDate) as
      | { night_rate: number | null; cleaning_fee: number | null; checked_at: string | null; method: string | null }
      | undefined;

    return {
      slot: c.slot,
      name: c.name,
      airbnbUrl: c.airbnb_url,
      bookingUrl: c.booking_url,
      nightRate: q?.night_rate ?? null,
      cleaningFee: q?.cleaning_fee ?? null,
      checkedAt: q?.checked_at ?? null,
      method: q?.method ?? null,
    };
  });

  // Historical / Same-Month Reference from archived + confirmed stays
  const targetMonth = stayDate.slice(5, 7);
  const hist = db
    .prepare(
      `SELECT COUNT(*) AS cnt, AVG(CASE WHEN nights > 0 AND subtotal > 0 THEN subtotal / nights ELSE NULL END) AS adr
       FROM reservations
       WHERE property_id = ? AND status IN ('archived', 'confirmed')
         AND substr(checkin, 6, 2) = ? AND checkin < ?`
    )
    .get(propertyId, targetMonth, stayDate) as { cnt: number; adr: number | null };

  const recentDecisions = db
    .prepare(
      `SELECT action, price_jpy, mode, status, actor_email, created_at
       FROM price_decision_log
       WHERE property_id = ? AND start_date <= ? AND end_date >= ?
       ORDER BY id DESC LIMIT 5`
    )
    .all(propertyId, stayDate, stayDate) as DatePricingDetail['recentDecisions'];

  return {
    propertyId,
    unit: unit.name_en,
    region: unit.region,
    date: stayDate,
    periodName: (rate?.period_name as string) || null,
    b24Price: (rate?.b24_price as number) ?? null,
    aiPrice: (rate?.ai_price as number) ?? null,
    autoPrice: (rate?.auto_price as number) ?? null,
    finalPrice: (rate?.final_price as number) ?? null,
    baseXIndex: (rate?.base_x_index as number) ?? null,
    compMedian: (rate?.comp_median as number) ?? null,
    floor40: unit.floor_40,
    floor50: unit.floor_50,
    softCeiling: unit.soft_ceiling,
    decisionStatus: (rate?.decision_status as string) || 'pending',
    comment: cleanJsonComment((rate?.ai_comment as string) || null) || null,
    explanation:
      cleanJsonComment((rate?.explanation as string) || null)
        .replace(/;\s*sources\s+[^·]+/gi, '')
        .replace(/\bmedian\s+(\d{4,6})\b/gi, (_m, n) => `median ¥${Number(n).toLocaleString()}`)
        .trim() || null,
    bookedStay: stay
      ? {
          reservationNo: stay.reservation_no,
          guestName: `${stay.guest_first} ${stay.guest_last}`.trim(),
          ota: stay.ota,
          guests: stay.guests,
          checkin: stay.checkin,
          checkout: stay.checkout,
          nightlyAvg: stay.subtotal && stay.nights > 0 ? Math.round(stay.subtotal / stay.nights) : null,
        }
      : null,
    comps,
    yoy: {
      samePeriodAdr: hist.adr ? Math.round(hist.adr) : null,
      samePeriodBookings: hist.cnt || 0,
      note: hist.cnt
        ? `Avg ADR across ${hist.cnt} prior stay${hist.cnt === 1 ? '' : 's'} in month ${targetMonth}`
        : `No prior recorded stays in month ${targetMonth} yet`,
    },
    recentDecisions,
  };
}

export function submitPriceDecision(
  db: DatabaseSync,
  user: UserSessionInfo,
  input: {
    propertyId: number;
    startDate: string;
    endDate: string;
    action: 'post' | 'keep' | 'edit_final';
    priceJpy?: number;
    note?: string;
  }
) {
  assertCanPostPrices(user);
  assertPropertyAccess(user, input.propertyId);
  const unit = getPermittedProperties(db, user).find((u) => u.property_id === input.propertyId);
  if (!unit) throw new Error('Property not found');

  const settings = readSettings(db);
  const mode = settings.pricing_write_on ? 'live' : 'safe_preview';
  const now = new Date().toISOString();

  // Check for booked dates inside range (Booked/Blocked Protection invariant!)
  const bookedConflict = db
    .prepare(
      `SELECT reservation_no, checkin, checkout FROM reservations
       WHERE property_id = ? AND status = 'confirmed' AND checkin <= ? AND checkout > ?
       LIMIT 1`
    )
    .get(input.propertyId, input.endDate, input.startDate) as
    | { reservation_no: string; checkin: string; checkout: string }
    | undefined;

  if (bookedConflict && input.action !== 'keep') {
    throw new Error(
      `Protected booked date in range (${bookedConflict.reservation_no}: ${bookedConflict.checkin}–${bookedConflict.checkout}). Booked nights cannot be repriced.`
    );
  }

  let validatedPrice: number | null = null;
  if (input.action === 'post' || input.action === 'edit_final') {
    const raw = Number(input.priceJpy);
    if (!Number.isFinite(raw) || raw <= 0) {
      throw new Error('Price must be a positive JPY number.');
    }
    validatedPrice = roundTo100(raw);
    if (validatedPrice < unit.floor_40) {
      throw new Error(
        `¥${validatedPrice.toLocaleString()} is below ${unit.name_en}'s active 40% margin floor (¥${unit.floor_40.toLocaleString()}).`
      );
    }
    if (validatedPrice > unit.soft_ceiling) {
      throw new Error(
        `¥${validatedPrice.toLocaleString()} exceeds ${unit.name_en}'s soft review ceiling (¥${unit.soft_ceiling.toLocaleString()}). Adjust ceiling in Properties → Costs first.`
      );
    }
  }

  const days = diffDaysIso(input.startDate, input.endDate) + 1;
  if (days < 1 || days > 90) throw new Error('Date range must be between 1 and 90 nights.');

  const prevRow = db
    .prepare(`SELECT b24_price FROM daily_rates WHERE property_id = ? AND stay_date = ?`)
    .get(input.propertyId, input.startDate) as { b24_price: number | null } | undefined;

  db.exec('BEGIN');
  try {
    for (let i = 0; i < days; i++) {
      const d = addDaysIso(input.startDate, i);
      if (input.action === 'keep') {
        db.prepare(
          `INSERT INTO daily_rates (property_id, stay_date, decision_status, decision_updated_at, decision_by, decision_note)
           VALUES (?, ?, 'kept', ?, ?, ?)
           ON CONFLICT(property_id, stay_date) DO UPDATE SET
             decision_status = 'kept',
             decision_updated_at = excluded.decision_updated_at,
             decision_by = excluded.decision_by,
             decision_note = excluded.decision_note`
        ).run(input.propertyId, d, now, user.email, input.note || 'Kept current Beds24 price');
      } else if (input.action === 'edit_final') {
        db.prepare(
          `INSERT INTO daily_rates (property_id, stay_date, final_price, decision_updated_at, decision_by, decision_note)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(property_id, stay_date) DO UPDATE SET
             final_price = excluded.final_price,
             decision_updated_at = excluded.decision_updated_at,
             decision_by = excluded.decision_by,
             decision_note = excluded.decision_note`
        ).run(input.propertyId, d, validatedPrice, now, user.email, input.note || 'Edited Final rate');
      } else {
        // Post (in safe_preview mode: records Final & marks posted locally without pushing to Beds24)
        db.prepare(
          `INSERT INTO daily_rates (property_id, stay_date, final_price, b24_price, decision_status, decision_updated_at, decision_by, decision_note)
           VALUES (?, ?, ?, ?, 'posted', ?, ?, ?)
           ON CONFLICT(property_id, stay_date) DO UPDATE SET
             final_price = excluded.final_price,
             b24_price = CASE WHEN ? = 'live' THEN excluded.final_price ELSE daily_rates.b24_price END,
             decision_status = 'posted',
             decision_updated_at = excluded.decision_updated_at,
             decision_by = excluded.decision_by,
             decision_note = excluded.decision_note`
        ).run(
          input.propertyId,
          d,
          validatedPrice,
          validatedPrice,
          now,
          user.email,
          mode === 'safe_preview' ? 'Recorded in Safe Preview (Live Beds24 upload locked)' : 'Posted to Beds24',
          mode
        );
      }
    }

    db.prepare(
      `INSERT INTO price_decision_log (
         property_id, start_date, end_date, action, price_jpy, prev_price_jpy,
         mode, status, actor_email, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`
    ).run(
      input.propertyId,
      input.startDate,
      input.endDate,
      input.action,
      validatedPrice,
      prevRow?.b24_price ?? null,
      mode,
      user.email,
      now
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAudit(db, user.email, `pricing.${input.action}`, 'property', `${input.propertyId}:${input.startDate}..${input.endDate}`, null, {
    priceJpy: validatedPrice,
    mode,
    days,
  });

  refreshAllPipelineHealth(db);
  emitAppEvent({ type: 'pricing_updated', propertyId: input.propertyId });
  scheduleInstantMirrorUpdate(db);

  return {
    ok: true,
    mode,
    action: input.action,
    priceJpy: validatedPrice,
    nights: days,
    detail:
      input.action === 'keep'
        ? `Kept current rate for ${unit.name_en} (${days}n).`
        : mode === 'safe_preview'
          ? `Saved ¥${validatedPrice?.toLocaleString()} for ${unit.name_en} (${days}n) in Safe Preview. Unlock Live Price Upload in Settings when ready.`
          : `Posted ¥${validatedPrice?.toLocaleString()} for ${unit.name_en} (${days}n).`,
  };
}
