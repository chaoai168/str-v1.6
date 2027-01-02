import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import type { UserSessionInfo } from '../types';
import { assertOwner, assertPropertyAccess } from './auth';
import { isAgyCliInstalled, isAgyModel, runGeminiCli } from './ai';
import { emitAppEvent } from './events';
import { refreshAllPipelineHealth } from './health';
import { createKbEntry } from './kb';
import { scheduleInstantMirrorUpdate } from './mirror';
import { readSettings } from './settings';
import { DEFAULT_MIRROR_SHEET_ID, uploadSheetsTabs } from './sheets-client';

export type ReportPeriodKey = 'last_month' | 'this_month' | 'next_month' | 'future' | 'rolling_12m' | 'custom';

export interface FinancialUnitRow {
  propertyId: number;
  unit: string;
  region: string;
  availableNights: number;
  occupiedNights: number;
  occPct: number;
  bookings: number;
  grossRevenue: number | null;
  payout: number | null;
  commission: number | null;
  cleaningCost: number | null;
  mgmtFee: number | null;
  grossMargin: number | null;
  grossMarginPct: number | null;
  fixedCost: number;
  netProfit: number | null;
  adr: number | null;
  revpar: number | null;
  alos: number | null;
  missingCount: number;
}

export interface TaxRuleRecord {
  id: number;
  jurisdiction: string;
  scope_region: string;
  tier_label: string;
  min_nightly_jpy: number;
  max_nightly_jpy: number | null;
  tax_per_person_night: number;
  effective_from: string;
  active: number;
  note: string | null;
}

function dayNum(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function fromDayNum(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10);
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function todayJstIso(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

function resolvePeriodRange(db: DatabaseSync, period: ReportPeriodKey, customStart?: string, customEnd?: string) {
  const todayIso = todayJstIso();
  const [y, m] = todayIso.split('-').map(Number);

  if (period === 'last_month') {
    const startDt = new Date(Date.UTC(y, m - 2, 1));
    const endDt = new Date(Date.UTC(y, m - 1, 1));
    const mName = SHORT_MONTHS[startDt.getUTCMonth()];
    return {
      start: startDt.toISOString().slice(0, 10),
      end: endDt.toISOString().slice(0, 10),
      label: `${mName} ${startDt.getUTCFullYear()}`,
      shortLabel: mName,
    };
  }
  if (period === 'this_month') {
    const startDt = new Date(Date.UTC(y, m - 1, 1));
    const endDt = new Date(Date.UTC(y, m, 1));
    const mName = SHORT_MONTHS[startDt.getUTCMonth()];
    return {
      start: startDt.toISOString().slice(0, 10),
      end: endDt.toISOString().slice(0, 10),
      label: `${mName} ${startDt.getUTCFullYear()}`,
      shortLabel: mName,
    };
  }
  if (period === 'next_month') {
    const startDt = new Date(Date.UTC(y, m, 1));
    const endDt = new Date(Date.UTC(y, m + 1, 1));
    const mName = SHORT_MONTHS[startDt.getUTCMonth()];
    return {
      start: startDt.toISOString().slice(0, 10),
      end: endDt.toISOString().slice(0, 10),
      label: `${mName} ${startDt.getUTCFullYear()}`,
      shortLabel: mName,
    };
  }
  if (period === 'rolling_12m') {
    const start = new Date(Date.UTC(y - 1, m, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    return { start, end, label: 'Rolling 12 Months', shortLabel: '12M' };
  }
  if (period === 'custom' && customStart && customEnd && customEnd > customStart) {
    return { start: customStart, end: customEnd, label: `${customStart} → ${customEnd}`, shortLabel: 'Custom' };
  }
  // Future: ALL booked days starting tomorrow through the furthest booked checkout date
  const start = fromDayNum(dayNum(todayIso) + 1);
  const maxRow = db
    .prepare(`SELECT MAX(checkout) AS max_co FROM reservations WHERE status IN ('confirmed', 'archived') AND checkout > ?`)
    .get(start) as { max_co: string | null } | undefined;
  const minEnd = fromDayNum(dayNum(todayIso) + 31);
  const end = maxRow?.max_co && maxRow.max_co > minEnd ? maxRow.max_co : minEnd;
  return { start, end, label: 'Future (From Tomorrow)', shortLabel: 'Future' };
}

function getScopedProperties(db: DatabaseSync, user: UserSessionInfo) {
  const where =
    user.role === 'owner'
      ? 'p.active = 1'
      : user.allowedPropertyIds.length
        ? `p.active = 1 AND p.id IN (${user.allowedPropertyIds.map(() => '?').join(',')})`
        : '1 = 0';
  const params = user.role === 'owner' ? [] : user.allowedPropertyIds;
  return db
    .prepare(
      `SELECT p.id, p.code, p.name_en, p.region,
              COALESCE(e.fixed_monthly_cost, 0) AS fixed_monthly_cost,
              COALESCE(e.clean_cost, 0) AS default_clean_cost,
              COALESCE(e.mgmt_fee_pct, 0) AS default_mgmt_pct
       FROM properties p
       LEFT JOIN property_economics e ON e.property_id = p.id
       WHERE ${where}
       ORDER BY CASE p.region WHEN 'Furano' THEN 0 WHEN 'Otaru' THEN 1 ELSE 2 END, p.name_en`
    )
    .all(...params) as Array<{
    id: number;
    code: string;
    name_en: string;
    region: string;
    fixed_monthly_cost: number;
    default_clean_cost: number;
    default_mgmt_pct: number;
  }>;
}

/**
 * Managerial Accounting P&L Report (preserves 06_Reports.gs strict non-zero missing-data rule!)
 */
export function getFinancialReport(
  db: DatabaseSync,
  user: UserSessionInfo,
  opts: { period?: ReportPeriodKey; startDate?: string; endDate?: string } = {}
) {
  const period = opts.period || 'this_month';
  const range = resolvePeriodRange(db, period, opts.startDate, opts.endDate);
  const pStart = dayNum(range.start);
  const pEnd = dayNum(range.end);
  const periodDays = Math.max(1, pEnd - pStart);
  const monthFactor = periodDays / 30;

  const props = getScopedProperties(db, user);
  const propIds = props.map((p) => p.id);
  if (!propIds.length) {
    return { range, kpis: null, units: [], regions: [], channels: [], issues: [] };
  }

  const ph = propIds.map(() => '?').join(',');
  const bookings = db
    .prepare(
      `SELECT r.id, r.beds24_ref, r.reservation_no, r.property_id, r.ota,
              r.checkin, r.checkout, r.nights, r.subtotal, r.cleaning_fee,
              r.commission, r.payout, r.act_clean, r.mgmt_fee, r.margin
       FROM reservations r
       WHERE r.status IN ('confirmed', 'archived')
         AND r.property_id IN (${ph})
         AND r.checkin < ? AND r.checkout > ?`
    )
    .all(...propIds, range.end, range.start) as Array<{
    id: number;
    beds24_ref: string;
    reservation_no: string;
    property_id: number;
    ota: string;
    checkin: string;
    checkout: string;
    nights: number;
    subtotal: number | null;
    cleaning_fee: number | null;
    commission: number | null;
    payout: number | null;
    act_clean: number | null;
    mgmt_fee: number | null;
    margin: number | null;
  }>;

  const issues: Array<{ ref: string; unit: string; checkin: string; detail: string }> = [];
  const channelMap = new Map<
    string,
    { ota: string; bookings: number; nights: number; grossRevenue: number; commission: number; payout: number }
  >();

  const unitRows: FinancialUnitRow[] = props.map((p) => {
    const unitBookings = bookings.filter((b) => b.property_id === p.id);
    const occupiedSet = new Set<number>();
    let rev = 0,
      revKnown = 0;
    let pay = 0,
      payKnown = 0;
    let comm = 0,
      commKnown = 0;
    let clean = 0,
      cleanKnown = 0;
    let mgmt = 0,
      mgmtKnown = 0;
    let marg = 0,
      margKnown = 0;
    let missingCount = 0;
    let totalStayNightsForAlos = 0;

    for (const b of unitBookings) {
      const bStart = dayNum(b.checkin);
      const bEnd = dayNum(b.checkout);
      if (bEnd <= bStart) {
        missingCount++;
        issues.push({ ref: b.reservation_no || b.beds24_ref, unit: p.name_en, checkin: b.checkin, detail: 'Checkout <= Check-in' });
        continue;
      }
      const ovStart = Math.max(bStart, pStart);
      const ovEnd = Math.min(bEnd, pEnd);
      const ovNights = Math.max(0, ovEnd - ovStart);
      if (ovNights === 0) continue;

      for (let d = ovStart; d < ovEnd; d++) occupiedSet.add(d);
      const weight = ovNights / (bEnd - bStart);
      totalStayNightsForAlos += bEnd - bStart;

      const missingFields: string[] = [];
      const gross =
        b.subtotal !== null || b.cleaning_fee !== null ? (b.subtotal || 0) + (b.cleaning_fee || 0) : null;
      if (gross !== null) {
        rev += gross * weight;
        revKnown++;
      } else missingFields.push('Subtotal');

      if (b.payout !== null) {
        pay += b.payout * weight;
        payKnown++;
      } else missingFields.push('Payout');

      if (b.commission !== null) {
        comm += b.commission * weight;
        commKnown++;
      } else missingFields.push('Commission');

      const cleanVal = b.act_clean !== null ? b.act_clean : p.default_clean_cost > 0 ? p.default_clean_cost : null;
      if (cleanVal !== null) {
        clean += cleanVal * weight;
        cleanKnown++;
      } else missingFields.push('Act_Clean');

      if (b.mgmt_fee !== null) {
        mgmt += b.mgmt_fee * weight;
        mgmtKnown++;
      } else missingFields.push('Mgmt_Fee');

      if (b.margin !== null) {
        marg += b.margin * weight;
        margKnown++;
      } else missingFields.push('Margin');

      if (missingFields.length > 0) {
        missingCount++;
        issues.push({
          ref: b.reservation_no || b.beds24_ref,
          unit: p.name_en,
          checkin: b.checkin,
          detail: `Missing ${missingFields.join(', ')}`,
        });
      }

      // OTA Channel rollup
      const otaKey = (b.ota || 'Direct').toUpperCase();
      const ch = channelMap.get(otaKey) || {
        ota: otaKey,
        bookings: 0,
        nights: 0,
        grossRevenue: 0,
        commission: 0,
        payout: 0,
      };
      ch.bookings += 1;
      ch.nights += ovNights;
      if (gross !== null) ch.grossRevenue += gross * weight;
      if (b.commission !== null) ch.commission += b.commission * weight;
      if (b.payout !== null) ch.payout += b.payout * weight;
      channelMap.set(otaKey, ch);
    }

    const occupiedNights = occupiedSet.size;
    const grossRevenue = revKnown > 0 ? Math.round(rev) : null;
    const payout = payKnown > 0 ? Math.round(pay) : null;
    const commission = commKnown > 0 ? Math.round(comm) : null;
    const cleaningCost = cleanKnown > 0 ? Math.round(clean) : null;
    const mgmtFee = mgmtKnown > 0 ? Math.round(mgmt) : null;
    const grossMargin = margKnown > 0 ? Math.round(marg) : null;
    const fixedCost = Math.round(p.fixed_monthly_cost * monthFactor);
    const netProfit = grossMargin !== null ? grossMargin - fixedCost : null;

    return {
      propertyId: p.id,
      unit: p.name_en,
      region: p.region,
      availableNights: periodDays,
      occupiedNights,
      occPct: Math.round((occupiedNights / periodDays) * 100),
      bookings: unitBookings.length,
      grossRevenue,
      payout,
      commission,
      cleaningCost,
      mgmtFee,
      grossMargin,
      grossMarginPct: grossMargin !== null && grossRevenue && grossRevenue > 0 ? Math.round((grossMargin / grossRevenue) * 1000) / 10 : null,
      fixedCost,
      netProfit,
      adr: grossRevenue !== null && occupiedNights > 0 ? Math.round(grossRevenue / occupiedNights) : null,
      revpar: grossRevenue !== null ? Math.round(grossRevenue / periodDays) : null,
      alos: unitBookings.length > 0 ? Math.round((totalStayNightsForAlos / unitBookings.length) * 10) / 10 : null,
      missingCount,
    };
  });

  // Region subtotals
  const regions = ['Furano', 'Otaru', 'Sapporo']
    .map((reg) => {
      const members = unitRows.filter((u) => u.region === reg);
      if (!members.length) return null;
      const avail = members.reduce((s, m) => s + m.availableNights, 0);
      const occ = members.reduce((s, m) => s + m.occupiedNights, 0);
      const gross = members.reduce((s, m) => s + (m.grossRevenue || 0), 0);
      const payout = members.reduce((s, m) => s + (m.payout || 0), 0);
      const margin = members.reduce((s, m) => s + (m.grossMargin || 0), 0);
      const fixed = members.reduce((s, m) => s + m.fixedCost, 0);
      return {
        region: reg,
        units: members.length,
        bookings: members.reduce((s, m) => s + m.bookings, 0),
        occPct: avail > 0 ? Math.round((occ / avail) * 100) : 0,
        grossRevenue: gross,
        payout,
        grossMargin: margin,
        grossMarginPct: gross > 0 ? Math.round((margin / gross) * 1000) / 10 : null,
        netProfit: margin - fixed,
        adr: occ > 0 ? Math.round(gross / occ) : null,
        revpar: avail > 0 ? Math.round(gross / avail) : null,
      };
    })
    .filter(Boolean);

  // Portfolio KPI totals
  const totalAvail = unitRows.reduce((s, u) => s + u.availableNights, 0);
  const totalOcc = unitRows.reduce((s, u) => s + u.occupiedNights, 0);
  const totalBookings = unitRows.reduce((s, u) => s + u.bookings, 0);
  const totalGross = unitRows.reduce((s, u) => s + (u.grossRevenue || 0), 0);
  const totalPayout = unitRows.reduce((s, u) => s + (u.payout || 0), 0);
  const totalComm = unitRows.reduce((s, u) => s + (u.commission || 0), 0);
  const totalClean = unitRows.reduce((s, u) => s + (u.cleaningCost || 0), 0);
  const totalMgmt = unitRows.reduce((s, u) => s + (u.mgmtFee || 0), 0);
  const totalMargin = unitRows.reduce((s, u) => s + (u.grossMargin || 0), 0);
  const totalFixed = unitRows.reduce((s, u) => s + u.fixedCost, 0);

  const channels = [...channelMap.values()].map((c) => ({
    ...c,
    grossRevenue: Math.round(c.grossRevenue),
    commission: Math.round(c.commission),
    payout: Math.round(c.payout),
    effectiveCommPct: c.grossRevenue > 0 ? Math.round((c.commission / c.grossRevenue) * 1000) / 10 : 0,
  }));

  // 12-Month Visual Trend Series (past 5 months + current + next 6 months booked pace, JST)
  const todayIso = todayJstIso();
  const [ty, tm] = todayIso.split('-').map(Number);
  const monthNames = SHORT_MONTHS;
  const trendStart = new Date(Date.UTC(ty, tm - 6, 1)).toISOString().slice(0, 10);
  const trendEnd = new Date(Date.UTC(ty, tm + 6, 1)).toISOString().slice(0, 10);
  const trendBookings = db
    .prepare(
      `SELECT property_id, checkin, checkout, subtotal, cleaning_fee, margin
       FROM reservations
       WHERE status IN ('confirmed', 'archived') AND property_id IN (${ph})
         AND checkin < ? AND checkout > ?`
    )
    .all(...propIds, trendEnd, trendStart) as Array<{
    property_id: number;
    checkin: string;
    checkout: string;
    subtotal: number | null;
    cleaning_fee: number | null;
    margin: number | null;
  }>;

  const monthlyTrend = [];
  for (let offset = -5; offset <= 6; offset++) {
    const mStartDt = new Date(Date.UTC(ty, tm - 1 + offset, 1));
    const mEndDt = new Date(Date.UTC(ty, tm + offset, 1));
    const mStart = dayNum(mStartDt.toISOString().slice(0, 10));
    const mEnd = dayNum(mEndDt.toISOString().slice(0, 10));
    const mDays = mEnd - mStart;
    let mRev = 0;
    let mMargin = 0;
    let mOcc = 0;
    for (const b of trendBookings) {
      const bs = dayNum(b.checkin);
      const be = dayNum(b.checkout);
      if (be <= bs) continue;
      const ov = Math.max(0, Math.min(be, mEnd) - Math.max(bs, mStart));
      if (!ov) continue;
      const w = ov / (be - bs);
      mOcc += ov;
      if (b.subtotal !== null || b.cleaning_fee !== null) mRev += ((b.subtotal || 0) + (b.cleaning_fee || 0)) * w;
      if (b.margin !== null) mMargin += b.margin * w;
    }
    const ym = mStartDt.toISOString().slice(0, 7);
    monthlyTrend.push({
      month: ym,
      label: monthNames[mStartDt.getUTCMonth()],
      isCurrent: offset === 0,
      isFuture: offset > 0,
      grossRevenue: Math.round(mRev),
      grossMargin: Math.round(mMargin),
      occPct: Math.min(100, Math.round((mOcc / Math.max(1, mDays * props.length)) * 100)),
    });
  }

  return {
    range,
    kpis: {
      grossRevenue: totalGross,
      payout: totalPayout,
      commission: totalComm,
      cleaningCost: totalClean,
      mgmtFee: totalMgmt,
      grossMargin: totalMargin,
      grossMarginPct: totalGross > 0 ? Math.round((totalMargin / totalGross) * 1000) / 10 : 0,
      fixedCost: totalFixed,
      netProfit: totalMargin - totalFixed,
      occPct: totalAvail > 0 ? Math.round((totalOcc / totalAvail) * 100) : 0,
      adr: totalOcc > 0 ? Math.round(totalGross / totalOcc) : 0,
      revpar: totalAvail > 0 ? Math.round(totalGross / totalAvail) : 0,
      bookings: totalBookings,
      occupiedNights: totalOcc,
      availableNights: totalAvail,
      missingIssueCount: issues.length,
    },
    monthlyTrend,
    units: unitRows,
    regions,
    channels,
    issues,
  };
}

/**
 * Hokkaido Prefecture + Municipal Accommodation Tax Ledger (driven by editable `tax_rules` in Settings)
 */
export function getTaxRules(db: DatabaseSync): TaxRuleRecord[] {
  return db
    .prepare(
      `SELECT id, jurisdiction, scope_region, tier_label, min_nightly_jpy, max_nightly_jpy,
              tax_per_person_night, effective_from, active, note
       FROM tax_rules
       ORDER BY CASE scope_region WHEN 'ALL' THEN 0 ELSE 1 END, jurisdiction, min_nightly_jpy`
    )
    .all() as unknown as TaxRuleRecord[];
}

export function saveTaxRule(
  db: DatabaseSync,
  actorEmail: string,
  rule: Partial<TaxRuleRecord> & {
    jurisdiction: string;
    scope_region: string;
    tier_label: string;
    min_nightly_jpy: number;
    tax_per_person_night: number;
    effective_from: string;
  }
): TaxRuleRecord {
  const now = new Date().toISOString();
  if (rule.id) {
    db.prepare(
      `UPDATE tax_rules
       SET jurisdiction = ?, scope_region = ?, tier_label = ?, min_nightly_jpy = ?,
           max_nightly_jpy = ?, tax_per_person_night = ?, effective_from = ?, active = ?, note = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      rule.jurisdiction,
      rule.scope_region,
      rule.tier_label,
      rule.min_nightly_jpy,
      rule.max_nightly_jpy ?? null,
      rule.tax_per_person_night,
      rule.effective_from,
      rule.active ?? 1,
      rule.note ?? null,
      now,
      rule.id
    );
    recordAudit(db, actorEmail, 'tax_rule.update', 'tax_rule', rule.id, null, rule);
    return db.prepare('SELECT * FROM tax_rules WHERE id = ?').get(rule.id) as unknown as TaxRuleRecord;
  }
  const res = db
    .prepare(
      `INSERT INTO tax_rules (
         jurisdiction, scope_region, tier_label, min_nightly_jpy, max_nightly_jpy,
         tax_per_person_night, effective_from, active, note, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      rule.jurisdiction,
      rule.scope_region,
      rule.tier_label,
      rule.min_nightly_jpy,
      rule.max_nightly_jpy ?? null,
      rule.tax_per_person_night,
      rule.effective_from,
      rule.active ?? 1,
      rule.note ?? null,
      now
    );
  recordAudit(db, actorEmail, 'tax_rule.create', 'tax_rule', Number(res.lastInsertRowid), null, rule);
  return db.prepare('SELECT * FROM tax_rules WHERE id = ?').get(Number(res.lastInsertRowid)) as unknown as TaxRuleRecord;
}

export function getTaxReport(db: DatabaseSync, user: UserSessionInfo, month?: string) {
  const jstNow = new Date(Date.now() + 9 * 3600_000);
  const defaultJstMonth = `${jstNow.getUTCFullYear()}-${String(jstNow.getUTCMonth() + 1).padStart(2, '0')}`;
  const targetMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : defaultJstMonth;
  const [y, m] = targetMonth.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);

  const props = getScopedProperties(db, user);
  // Strictly `< end` so rules effective on the 1st of the next month never leak into the prior month
  const rules = getTaxRules(db).filter((r) => r.active === 1 && r.effective_from < end);
  const propIds = props.map((p) => p.id);
  if (!propIds.length) {
    return { month: targetMonth, rules, byJurisdiction: [], byUnit: [], totalTaxDue: 0, totalGuestNights: 0 };
  }

  const ph = propIds.map(() => '?').join(',');
  const bookings = db
    .prepare(
      `SELECT r.id, r.reservation_no, r.property_id, r.status, r.checkin, r.checkout, r.nights,
              r.guest_first, r.guest_last, r.adults, r.children, r.act_ttl, r.act_note,
              r.subtotal
       FROM reservations r
       WHERE r.status IN ('confirmed', 'archived')
         AND r.property_id IN (${ph})
         AND r.checkin < ? AND r.checkout > ?
       ORDER BY r.checkin ASC, r.id ASC`
    )
    .all(...propIds, end, start) as Array<{
    id: number;
    reservation_no: string;
    property_id: number;
    status: string;
    checkin: string;
    checkout: string;
    nights: number;
    guest_first: string | null;
    guest_last: string | null;
    adults: number;
    children: number;
    act_ttl: number | null;
    act_note: string | null;
    subtotal: number | null;
  }>;

  const resolveGuests = (b: { act_ttl: number | null; adults: number; children: number }): number => {
    if (b.act_ttl !== null && b.act_ttl !== undefined && b.act_ttl > 0) return Math.round(b.act_ttl);
    const booked = Math.round((b.adults || 0) + (b.children || 0));
    return booked > 0 ? booked : 0;
  };

  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthDates: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    monthDates.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }

  const jurisdictionTotals = new Map<string, { jurisdiction: string; guestNights: number; taxDue: number; stays: number }>();

  const byUnit = props.map((p) => {
    const unitStays = bookings.filter((b) => b.property_id === p.id);
    let stayNights = 0;
    let guestNights = 0;
    let prefTax = 0;
    let muniTax = 0;
    let missingRateCount = 0;

    for (const b of unitStays) {
      const overlapDates = monthDates.filter((dateIso) => b.checkin <= dateIso && b.checkout > dateIso);
      const ovNights = overlapDates.length;
      if (ovNights <= 0) continue;

      const g = resolveGuests(b);
      if (g <= 0) {
        missingRateCount++;
        continue;
      }

      const gn = ovNights * g;
      stayNights += ovNights;
      guestNights += gn;

      if (b.subtotal === null || b.nights <= 0) {
        missingRateCount++;
        continue;
      }
      // Accommodation-only rate per person per night (excluding cleaning fee)
      const ppn = Math.round(b.subtotal / b.nights / g);
      const stayedJurisdictions = new Set<string>();

      for (const nightIso of overlapDates) {
        const latestEffByGroup = new Map<string, string>();
        for (const rule of rules) {
          if (rule.effective_from > nightIso) continue;
          if (rule.scope_region !== 'ALL' && rule.scope_region !== p.region) continue;
          const groupKey = `${rule.jurisdiction}::${rule.scope_region}`;
          const prev = latestEffByGroup.get(groupKey);
          if (!prev || rule.effective_from > prev) {
            latestEffByGroup.set(groupKey, rule.effective_from);
          }
        }
        for (const rule of rules) {
          if (rule.effective_from > nightIso) continue;
          if (rule.scope_region !== 'ALL' && rule.scope_region !== p.region) continue;
          const groupKey = `${rule.jurisdiction}::${rule.scope_region}`;
          if (rule.effective_from !== latestEffByGroup.get(groupKey)) continue;
          if (ppn < rule.min_nightly_jpy) continue;
          if (rule.max_nightly_jpy !== null && ppn > rule.max_nightly_jpy) continue;
          const tax = g * rule.tax_per_person_night;
          if (rule.scope_region === 'ALL') prefTax += tax;
          else muniTax += tax;

          const j = jurisdictionTotals.get(rule.jurisdiction) || {
            jurisdiction: rule.jurisdiction,
            guestNights: 0,
            taxDue: 0,
            stays: 0,
          };
          j.guestNights += g;
          j.taxDue += tax;
          if (!stayedJurisdictions.has(rule.jurisdiction)) {
            j.stays += 1;
            stayedJurisdictions.add(rule.jurisdiction);
          }
          jurisdictionTotals.set(rule.jurisdiction, j);
        }
      }
    }

    return {
      propertyId: p.id,
      code: p.code,
      unit: p.name_en,
      region: p.region,
      stayNights,
      guestNights,
      prefecturalTax: prefTax,
      municipalTax: muniTax,
      totalTax: prefTax + muniTax,
      missingRateCount,
    };
  });

  const totalTaxDue = byUnit.reduce((s, u) => s + u.totalTax, 0);
  const totalGuestNights = byUnit.reduce((s, u) => s + u.guestNights, 0);

  // Exact 宿泊税 monthly ledger (Tokinoma, Shirakaba, Pier6 + daily 101/103/202/203 breakdown)
  const curY = jstNow.getUTCFullYear();
  const curM = jstNow.getUTCMonth() + 1;
  const SHORT_M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mkMonthTab = (key: 'last' | 'this' | 'next', delta: number) => {
    const dt = new Date(Date.UTC(curY, curM - 1 + delta, 1));
    const yy = dt.getUTCFullYear();
    const mm = dt.getUTCMonth() + 1;
    return {
      key,
      ym: `${yy}-${String(mm).padStart(2, '0')}`,
      monthNumber: mm,
      shortLabel: SHORT_M[mm - 1],
    };
  };
  const monthTabs = [mkMonthTab('last', -1), mkMonthTab('this', 0), mkMonthTab('next', 1)];

  const propCodeById = new Map(props.map((p) => [p.id, p.code]));
  const days: Array<{
    day: number;
    dateIso: string;
    tokinoma: number;
    shirakaba: number;
    pier6: number;
    p101: number;
    p103: number;
    p202: number;
    p203: number;
  }> = [];

  for (let d = 1; d <= daysInMonth; d++) {
    const dateIso = monthDates[d - 1];
    let tokinoma = 0;
    let shirakaba = 0;
    let p101 = 0;
    let p103 = 0;
    let p202 = 0;
    let p203 = 0;

    for (const b of bookings) {
      if (!(b.checkin <= dateIso && b.checkout > dateIso)) continue;
      const g = resolveGuests(b);
      if (g <= 0) continue;
      const code = propCodeById.get(b.property_id);
      if (code === 'TOKINOMA') tokinoma += g;
      else if (code === 'SHIRAKABA') shirakaba += g;
      else if (code === 'PIER6-101') p101 += g;
      else if (code === 'PIER6-103') p103 += g;
      else if (code === 'PIER6-202') p202 += g;
      else if (code === 'PIER6-203') p203 += g;
    }

    days.push({
      day: d,
      dateIso,
      tokinoma,
      shirakaba,
      pier6: p101 + p103 + p202 + p203,
      p101,
      p103,
      p202,
      p203,
    });
  }

  const summarizeCodes = (codes: string[]) => {
    const matched = byUnit.filter((u) => codes.includes(u.code));
    const gn = matched.reduce((s, u) => s + u.guestNights, 0);
    const cityTax = matched.reduce((s, u) => s + u.municipalTax, 0);
    const prefTax = matched.reduce((s, u) => s + u.prefecturalTax, 0);
    return {
      guestNights: gn,
      cityTax,
      prefTax,
      cityRate: gn > 0 ? Math.round(cityTax / gn) : 0,
      prefRate: gn > 0 ? Math.round(prefTax / gn) : 0,
      totalTax: cityTax + prefTax,
    };
  };

  const TAX_LEDGER_CODES = new Set(['TOKINOMA', 'SHIRAKABA', 'PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203']);
  const propNameById = new Map(props.map((p) => [p.id, p.name_en]));
  const stays = bookings
    .filter((b) => TAX_LEDGER_CODES.has(propCodeById.get(b.property_id) || ''))
    .map((b) => ({
      id: b.id,
      propertyCode: propCodeById.get(b.property_id) || '',
      unit: propNameById.get(b.property_id) || '',
      checkin: b.checkin,
      checkout: b.checkout,
      guestName: `${b.guest_first || ''} ${b.guest_last || ''}`.trim() || b.reservation_no,
      status: b.status,
      bookedGuests: (b.adults || 0) + (b.children || 0),
      actTtl: b.act_ttl,
      actNote: b.act_note,
    }));

  const ledger = {
    title: `宿泊税 ${m}月`,
    monthNumber: m,
    summary: {
      tokinoma: summarizeCodes(['TOKINOMA']),
      shirakaba: summarizeCodes(['SHIRAKABA']),
      pier6: summarizeCodes(['PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203']),
    },
    days,
    stays,
  };

  return {
    month: targetMonth,
    monthNumber: m,
    monthTabs,
    ledger,
    rules,
    byJurisdiction: [...jurisdictionTotals.values()],
    byUnit,
    totalTaxDue,
    totalGuestNights,
  };
}

export function buildMonthlyTaxSheetTab(
  db: DatabaseSync,
  user: UserSessionInfo,
  month: string
): { title: string; values: Array<Array<string | number>> } {
  const report = getTaxReport(db, user, month);
  const { ledger } = report;
  if (!ledger) return { title: `宿泊税 ${parseInt(month.slice(5, 7), 10) || 1}月`, values: [] };
  const lastRow = 10 + ledger.days.length;

  const values: Array<Array<string | number>> = [
    [ledger.title],
    [],
    ['', 'Tokinoma', 'Shirakaba', 'Pier6'],
    ['人数 x 日', `=SUM(B11:B${lastRow})`, `=SUM(C11:C${lastRow})`, `=SUM(D11:D${lastRow})`],
    ['市税 (¥)', ledger.summary.tokinoma.cityTax, ledger.summary.shirakaba.cityTax, ledger.summary.pier6.cityTax],
    ['道税 (¥)', ledger.summary.tokinoma.prefTax, ledger.summary.shirakaba.prefTax, ledger.summary.pier6.prefTax],
    ['合計税額 (¥)', '=B5+B6', '=C5+C6', '=D5+D6'],
    [],
    ['', '', '', '', 'Pier6'],
    ['Day', 'Tokinoma', 'Shirakaba', 'Pier6', '101', '103', '202', '203'],
    ...ledger.days.map((d, idx) => {
      const rowNum = 11 + idx;
      return [d.day, d.tokinoma, d.shirakaba, `=SUM(E${rowNum}:H${rowNum})`, d.p101, d.p103, d.p202, d.p203];
    }),
  ];

  return { title: ledger.title, values };
}

export async function uploadMonthlyTaxTabToMirror(
  db: DatabaseSync,
  user: UserSessionInfo,
  month: string
): Promise<{ tabTitle: string; method: string; detail: string }> {
  assertOwner(user);
  const settings = readSettings(db);
  const sheetId = settings.sheet_mirror_spreadsheet_id || DEFAULT_MIRROR_SHEET_ID;
  const tab = buildMonthlyTaxSheetTab(db, user, month);
  const res = await uploadSheetsTabs(sheetId, [tab]);
  return { tabTitle: tab.title, method: res.method, detail: res.detail };
}

/**
 * Automatic 1st-of-month (JST) upload of previous month's 宿泊税 tab to the updated Mirror Sheet.
 * Idempotent via `settings.last_tax_sheet_uploaded_month`.
 */
export async function maybeAutoUploadFirstOfMonthTax(db: DatabaseSync): Promise<void> {
  if (process.env.NODE_ENV === 'test' || process.env.STR_DB_PATH?.includes('str-unified-test-')) return;
  if (process.platform !== 'linux' && process.env.STR_ALLOW_LOCAL_MIRROR !== '1') return;

  const jstNow = new Date(Date.now() + 9 * 3600_000);
  if (jstNow.getUTCDate() !== 1) return;

  const prevDt = new Date(Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth() - 1, 1));
  const prevYm = `${prevDt.getUTCFullYear()}-${String(prevDt.getUTCMonth() + 1).padStart(2, '0')}`;

  const row = db
    .prepare(`SELECT value_json FROM settings WHERE key = 'last_tax_sheet_uploaded_month'`)
    .get() as { value_json: string } | undefined;
  if (row?.value_json === JSON.stringify(prevYm)) return;

  const ownerUser: UserSessionInfo = {
    id: 0,
    email: 'system@str.local',
    name: 'System',
    role: 'owner',
    uiLang: 'en',
    canPostPrices: true,
    allowedPropertyIds: [],
  };

  const res = await uploadMonthlyTaxTabToMirror(db, ownerUser, prevYm);
  if (res.method !== 'skipped') {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('last_tax_sheet_uploaded_month', ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(prevYm));
  }
}

/**
 * Reviews Inbox, Scorecards & Closed-Loop Action Tracker
 */
const REVIEW_GROUPS: Array<{ id: string; label: string; codes: string[] }> = [
  { id: 'tokinoma', label: 'Tokinoma', codes: ['TOKINOMA'] },
  { id: 'shirakaba', label: 'Shirakaba', codes: ['SHIRAKABA'] },
  { id: 'pier6', label: 'PIER6', codes: ['PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203'] },
  { id: 'lavender', label: 'Lavender', codes: ['LAVENDER'] },
  { id: 'lilac', label: 'Lilac', codes: ['LILAC'] },
  { id: 'larc', label: "L'Arc", codes: ['LARC201', 'LARC202', 'LARC203', 'LARC303'] },
  { id: 'odori', label: 'Odori', codes: ['ODORI501', 'ODORI601'] },
];

export function getReviewsWorkspace(db: DatabaseSync, user: UserSessionInfo) {
  const props = getScopedProperties(db, user);
  const propIds = props.map((p) => p.id);
  if (!propIds.length) {
    return { reviews: [], scorecards: [], scoreboards: [], actions: [], summary: { total: 0, unreplied: 0, openActions: 0 } };
  }
  const ph = propIds.map(() => '?').join(',');

  const reviews = db
    .prepare(
      `SELECT r.*, p.name_en AS unit, p.code AS unit_code, p.region,
              (SELECT res.checkin FROM reservations res
               WHERE res.property_id = r.property_id
                 AND ((r.reservation_no IS NOT NULL AND res.reservation_no = r.reservation_no)
                   OR (r.beds24_ref IS NOT NULL AND res.beds24_ref = r.beds24_ref))
               LIMIT 1) AS stay_checkin,
              (SELECT res.checkout FROM reservations res
               WHERE res.property_id = r.property_id
                 AND ((r.reservation_no IS NOT NULL AND res.reservation_no = r.reservation_no)
                   OR (r.beds24_ref IS NOT NULL AND res.beds24_ref = r.beds24_ref))
               LIMIT 1) AS stay_checkout
       FROM reviews r
       JOIN properties p ON p.id = r.property_id
       WHERE r.property_id IN (${ph})
       ORDER BY r.review_date DESC, r.id DESC
       LIMIT 1000`
    )
    .all(...propIds) as Array<Record<string, unknown>>;

  const avg = (arr: Array<Record<string, unknown>>, field = 'overall_score') => {
    const nums = arr.map((x) => Number(x[field])).filter((n) => Number.isFinite(n) && n > 0);
    return nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : null;
  };

  const scorecards = props.map((p) => {
    const unitRevs = reviews.filter((r) => Number(r.property_id) === p.id);
    const abb = unitRevs.filter((r) => r.ota === 'ABB' && r.overall_score !== null);
    const bkg = unitRevs.filter((r) => r.ota === 'BKG' && r.overall_score !== null);
    const abbAvg = avg(abb);
    const bkgAvg = avg(bkg);
    return {
      propertyId: p.id,
      code: p.code,
      unit: p.name_en,
      region: p.region,
      totalReviews: unitRevs.length,
      unreplied: unitRevs.filter((r) => r.reply_status !== 'replied').length,
      abbScore: abbAvg,
      abbCount: abb.length,
      bkgScore: bkgAvg,
      bkgCount: bkg.length,
      cleanliness: avg(unitRevs, 'cleanliness'),
      location: avg(unitRevs, 'location'),
      valueScore: avg(unitRevs, 'value_score'),
      accuracy: avg(unitRevs, 'accuracy'),
      alert: (abbAvg !== null && abbAvg < 4.7) || (bkgAvg !== null && bkgAvg < 8.5),
    };
  });

  const propByCode = new Map(props.map((p) => [p.code, p]));
  const scoreboards = REVIEW_GROUPS.map((g) => {
    const groupProps = g.codes.map((c) => propByCode.get(c)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (!groupProps.length) return null;
    const gPropIds = new Set(groupProps.map((p) => p.id));
    const gRevs = reviews.filter((r) => gPropIds.has(Number(r.property_id)));
    const abb = gRevs.filter((r) => r.ota === 'ABB' && r.overall_score !== null);
    const bkg = gRevs.filter((r) => r.ota === 'BKG' && r.overall_score !== null);
    const lowScores = gRevs.filter((r) => {
      const s = Number(r.overall_score);
      if (!Number.isFinite(s) || s <= 0) return false;
      return r.ota === 'ABB' ? s <= 3 : s <= 7;
    }).length;

    const bkgByUnit =
      g.id === 'odori'
        ? groupProps.map((p) => {
            const uBkg = bkg.filter((r) => Number(r.property_id) === p.id);
            const shortUnit = p.code.replace(/^ODORI/i, '');
            return {
              unitLabel: shortUnit,
              score: avg(uBkg),
              count: uBkg.length,
            };
          })
        : null;

    return {
      groupId: g.id,
      label: g.label,
      primaryPropertyId: groupProps[0].id,
      propertyIds: groupProps.map((p) => p.id),
      totalReviews: gRevs.length,
      unreplied: gRevs.filter((r) => r.reply_status !== 'replied').length,
      abbScore: avg(abb),
      abbCount: abb.length,
      bkgScore: avg(bkg),
      bkgCount: bkg.length,
      bkgByUnit,
      lowScores,
      abbCategories: {
        cleanliness: avg(abb, 'cleanliness'),
        location: avg(abb, 'location'),
        value: avg(abb, 'value_score'),
        accuracy: avg(abb, 'accuracy'),
        checkin: avg(abb, 'checkin_score'),
        communication: avg(abb, 'communication_score'),
      },
      bkgCategories: {
        cleanliness: avg(bkg, 'cleanliness'),
        location: avg(bkg, 'location'),
        value: avg(bkg, 'value_score'),
        comfort: avg(bkg, 'comfort_score'),
        facilities: avg(bkg, 'facilities_score'),
        staff: avg(bkg, 'staff_score'),
      },
    };
  }).filter((x): x is NonNullable<typeof x> => Boolean(x));

  const actions = db
    .prepare(
      `SELECT a.*, p.name_en AS unit, p.code AS unit_code, p.region
       FROM review_actions a
       JOIN properties p ON p.id = a.property_id
       WHERE a.property_id IN (${ph})
       ORDER BY CASE a.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, a.id DESC`
    )
    .all(...propIds) as Array<Record<string, unknown>>;

  const cutoff30 = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const reviewsWithRecency: Array<Record<string, unknown> & { isRecent: boolean }> = reviews.map((r) => ({
    ...r,
    isRecent: String(r.review_date || '') >= cutoff30,
  }));

  return {
    reviews: reviewsWithRecency,
    scorecards,
    scoreboards,
    actions,
    summary: {
      total: reviewsWithRecency.length,
      unreplied: reviewsWithRecency.filter((r) => r.reply_status !== 'replied').length,
      unrepliedRecent: reviewsWithRecency.filter((r) => r.reply_status !== 'replied' && r.isRecent).length,
      openActions: actions.filter((a) => a.status !== 'done').length,
    },
  };
}

export function generateReviewReplyDraft(db: DatabaseSync, user: UserSessionInfo, reviewId: number): string {
  const rev = db
    .prepare(
      `SELECT r.*, p.name_en AS unit, p.name_ja AS unit_ja
       FROM reviews r JOIN properties p ON p.id = r.property_id
       WHERE r.id = ?`
    )
    .get(reviewId) as
    | {
        property_id: number;
        unit: string;
        unit_ja: string;
        reviewer_name: string | null;
        language: string | null;
        overall_score: number | null;
        score_scale: number;
        comments: string | null;
        positive_text: string | null;
        negative_text: string | null;
      }
    | undefined;
  if (!rev) throw new Error('Review not found');
  assertPropertyAccess(user, rev.property_id);

  const isJa = (rev.language || '').toLowerCase().startsWith('ja') || /[\u3040-\u30ff\u4e00-\u9faf]/.test(rev.comments || '');
  const guest = rev.reviewer_name?.trim() || (isJa ? 'お客様' : 'there');
  const hasNeg = Boolean(rev.negative_text?.trim() || (rev.overall_score !== null && rev.overall_score / rev.score_scale < 0.85));

  const draft = isJa
    ? `${guest}様\n\nこの度は${rev.unit_ja || rev.unit}にご宿泊いただき、温かいレビューをお寄せくださり誠にありがとうございます。${
        hasNeg
          ? '\n\nご指摘いただいた点につきましては真摯に受け止め、より快適にお過ごしいただけるよう速やかに改善を進めてまいります。'
          : '\n\n快適にお過ごしいただけたご様子を伺い、スタッフ一同大変嬉しく存じます。'
      }\n\nまた北海道にお越しの際は、ぜひお迎えできますことを心より楽しみにしております。\n\n${rev.unit_ja || rev.unit} チーム`
    : `Dear ${guest},\n\nThank you very much for staying at ${rev.unit} and taking the time to share your review.${
        hasNeg
          ? '\n\nWe sincerely appreciate your constructive feedback and are addressing the points you raised so future stays are even smoother.'
          : '\n\nWe are delighted to hear you enjoyed your stay and hope it made your Hokkaido trip memorable.'
      }\n\nWe would love to welcome you back anytime.\n\nWarm regards,\nThe ${rev.unit} Team`;

  db.prepare(`UPDATE reviews SET draft_reply = ?, reply_status = CASE WHEN reply_status = 'replied' THEN 'replied' ELSE 'drafted' END, updated_at = ? WHERE id = ?`).run(
    draft,
    new Date().toISOString(),
    reviewId
  );
  return draft;
}

export function markReviewReplied(db: DatabaseSync, user: UserSessionInfo, reviewId: number, replyText: string) {
  const rev = db.prepare('SELECT property_id FROM reviews WHERE id = ?').get(reviewId) as { property_id: number } | undefined;
  if (!rev) throw new Error('Review not found');
  assertPropertyAccess(user, rev.property_id);
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE reviews SET host_reply = ?, draft_reply = ?, reply_date = ?, reply_status = 'replied', updated_at = ? WHERE id = ?`
  ).run(replyText.trim(), replyText.trim(), now.slice(0, 10), now, reviewId);
  refreshAllPipelineHealth(db);
  emitAppEvent({ type: 'reviews_updated', propertyId: rev.property_id });
}

export function upsertReviewAction(
  db: DatabaseSync,
  user: UserSessionInfo,
  input: {
    id?: number;
    propertyId: number;
    category?: string;
    title: string;
    detail?: string | null;
    assignee?: string;
    dueDate?: string | null;
    status?: 'open' | 'in_progress' | 'done';
    publishToKb?: boolean;
  }
) {
  assertPropertyAccess(user, input.propertyId);
  const now = new Date().toISOString();
  let actionId = input.id;

  if (actionId) {
    const existing = db
      .prepare('SELECT property_id FROM review_actions WHERE id = ?')
      .get(actionId) as { property_id: number } | undefined;
    if (!existing) throw new Error('Review action not found');
    assertPropertyAccess(user, existing.property_id);
    db.prepare(
      `UPDATE review_actions
       SET category = COALESCE(?, category), title = ?, detail = ?, assignee = COALESCE(?, assignee),
           due_date = ?, status = COALESCE(?, status), updated_at = ?
       WHERE id = ?`
    ).run(
      input.category || null,
      input.title.trim(),
      input.detail ?? null,
      input.assignee || null,
      input.dueDate ?? null,
      input.status || null,
      now,
      actionId
    );
  } else {
    const res = db
      .prepare(
        `INSERT INTO review_actions (property_id, category, title, detail, assignee, due_date, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.propertyId,
        input.category || 'Maintenance',
        input.title.trim(),
        input.detail ?? null,
        input.assignee || 'Owner',
        input.dueDate ?? null,
        input.status || 'open',
        now,
        now
      );
    actionId = Number(res.lastInsertRowid);
  }

  // Zero-silo loop: 1-click Publish resolved review improvement directly into Property KB!
  let pushedKbId: number | null = null;
  if (input.publishToKb) {
    const kbEntry = createKbEntry(
      db,
      {
        scope: 'property',
        propertyId: input.propertyId,
        category: input.category === 'Guide' || input.category === 'Listing' ? 'checkin' : 'amenities',
        question: input.title.trim(),
        answerEn: input.detail?.trim() || `• Confirmed guest note from review improvement: ${input.title.trim()}`,
        sourceType: 'manual',
        sourceRef: `review_action:${actionId}`,
        needsReview: false,
        evidenceStatus: 'Verified',
      },
      user.email
    );
    pushedKbId = kbEntry.id;
    db.prepare(`UPDATE review_actions SET pushed_kb_id = ?, status = 'done', updated_at = ? WHERE id = ?`).run(
      pushedKbId,
      now,
      actionId
    );
  }

  emitAppEvent({ type: 'reviews_updated', propertyId: input.propertyId });
  scheduleInstantMirrorUpdate(db);
  return { id: actionId, pushedKbId };
}

export function deleteReviewAction(db: DatabaseSync, user: UserSessionInfo, actionId: number) {
  const row = db.prepare('SELECT property_id FROM review_actions WHERE id = ?').get(actionId) as
    | { property_id: number }
    | undefined;
  if (!row) return;
  assertPropertyAccess(user, row.property_id);
  db.prepare('DELETE FROM review_actions WHERE id = ?').run(actionId);
  emitAppEvent({ type: 'reviews_updated', propertyId: row.property_id });
  scheduleInstantMirrorUpdate(db);
}

interface ReviewAnalysisOutput {
  positives: string[];
  negatives: string[];
  recommendations: string[];
}

function parseReviewAnalysisJson(raw: string): ReviewAnalysisOutput | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as Partial<ReviewAnalysisOutput>;
    const cleanArr = (arr: unknown, max: number) =>
      Array.isArray(arr)
        ? arr
            .map((x) => String(x || '').replace(/^[•\-*]\s*/, '').trim())
            .filter((x) => x.length >= 4)
            .slice(0, max)
        : [];
    return {
      positives: cleanArr(parsed.positives, 4),
      negatives: cleanArr(parsed.negatives, 4),
      recommendations: cleanArr(parsed.recommendations, 4),
    };
  } catch {
    return null;
  }
}

export async function analyzePropertyGroupReviews(
  db: DatabaseSync,
  user: UserSessionInfo,
  groupId: string
): Promise<{
  groupId: string;
  label: string;
  positives: number;
  negatives: number;
  recommendations: number;
  model: string;
  durationMs: number;
}> {
  const group = REVIEW_GROUPS.find((g) => g.id === groupId);
  if (!group) throw new Error(`Unknown review property group: ${groupId}`);

  const props = getScopedProperties(db, user).filter((p) => group.codes.includes(p.code));
  if (!props.length) throw new Error(`No accessible properties for group: ${groupId}`);

  const propIds = props.map((p) => p.id);
  const ph = propIds.map(() => '?').join(',');
  const revs = db
    .prepare(
      `SELECT ota, review_date, overall_score, score_scale, comments, positive_text, negative_text
       FROM reviews
       WHERE property_id IN (${ph})
       ORDER BY review_date DESC
       LIMIT 120`
    )
    .all(...propIds) as Array<{
    ota: string;
    review_date: string;
    overall_score: number | null;
    score_scale: number;
    comments: string | null;
    positive_text: string | null;
    negative_text: string | null;
  }>;

  const textLines = revs
    .map((r) => {
      const parts = [
        r.comments?.trim(),
        r.positive_text?.trim() ? `+ ${r.positive_text.trim()}` : '',
        r.negative_text?.trim() ? `- ${r.negative_text.trim()}` : '',
      ].filter(Boolean);
      if (!parts.length) return null;
      return `[${r.ota} ${r.overall_score ?? '-'}/${r.score_scale} ${r.review_date}] ${parts.join(' | ')}`;
    })
    .filter((x): x is string => Boolean(x));

  const settings = readSettings(db);
  const configuredModel = settings.ai_model_fast || 'gemini-2.5-flash';
  const model = isAgyModel(configuredModel) && !isAgyCliInstalled() ? 'gemini-2.5-flash' : configuredModel;

  if (textLines.length === 0) {
    return {
      groupId: group.id,
      label: group.label,
      positives: 0,
      negatives: 0,
      recommendations: 0,
      model,
      durationMs: 0,
    };
  }

  const prompt = [
    `You are an executive short-term rental operations analyst for Hokkaido property "${group.label}".`,
    `Analyze ALL ${textLines.length} written guest reviews below and return STRICT JSON ONLY (no markdown, no explanation) with this exact schema:`,
    `{"positives":["..."],"negatives":["..."],"recommendations":["..."]}`,
    `Rules:`,
    `- positives: 3 to 4 crisp, factual 1-sentence points (max 14 words each) summarizing what guests consistently praised.`,
    `- negatives: 2 to 4 crisp, factual 1-sentence points (max 14 words each) summarizing real guest complaints or friction (empty array if none).`,
    `- recommendations: 2 to 4 concrete, actionable host fixes directly addressing the negatives (empty array if no negatives).`,
    `- Plain English only. No fluff, no guest names, no speculation beyond the reviews.`,
    ``,
    `REVIEWS:`,
    ...textLines.slice(0, 90),
  ].join('\n');

  const res = await runGeminiCli(prompt, { model, effort: settings.ai_effort, timeoutMs: 75_000 });
  if (!res.ok) {
    throw new Error(res.error || 'AI review analysis failed');
  }
  const parsed = parseReviewAnalysisJson(res.text);
  if (!parsed) {
    throw new Error('AI returned unreadable analysis JSON');
  }

  const primaryProp = props[0];
  const today = new Date().toISOString().slice(0, 10);
  const detailTag = `AI Analysis · ${today}`;
  const assignee = primaryProp.region === 'Sapporo' ? 'Sapporo Manager' : 'Owner';

  db.exec('BEGIN');
  try {
    // Replace only previous open AI-generated points for this property group; preserve manual & completed points
    db.prepare(
      `DELETE FROM review_actions
       WHERE property_id IN (${ph})
         AND status != 'done'
         AND (detail LIKE 'AI Analysis%' OR detail LIKE 'Extracted from%')`
    ).run(...propIds);

    const ins = db.prepare(
      `INSERT INTO review_actions (property_id, ota, category, title, detail, assignee, status, created_at, updated_at)
       VALUES (?, 'ALL', ?, ?, ?, ?, 'open', datetime('now'), datetime('now'))`
    );

    for (const p of parsed.positives) {
      ins.run(primaryProp.id, 'positive', p, detailTag, assignee);
    }
    for (const n of parsed.negatives) {
      ins.run(primaryProp.id, 'negative', n, detailTag, assignee);
    }
    for (const rec of parsed.recommendations) {
      ins.run(primaryProp.id, 'ai_rec', rec, detailTag, assignee);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  emitAppEvent({ type: 'reviews_updated', propertyId: primaryProp.id });
  scheduleInstantMirrorUpdate(db);

  return {
    groupId: group.id,
    label: group.label,
    positives: parsed.positives.length,
    negatives: parsed.negatives.length,
    recommendations: parsed.recommendations.length,
    model: res.model,
    durationMs: res.durationMs,
  };
}

export async function batchAnalyzeAllReviewGroups(db: DatabaseSync, user: UserSessionInfo) {
  const props = getScopedProperties(db, user);
  const propCodes = new Set(props.map((p) => p.code));
  const results = [];
  for (const g of REVIEW_GROUPS) {
    if (!g.codes.some((c) => propCodes.has(c))) continue;
    try {
      const r = await analyzePropertyGroupReviews(db, user, g.id);
      results.push({ ok: true, ...r });
    } catch (err) {
      results.push({
        ok: false,
        groupId: g.id,
        label: g.label,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return results;
}

export interface IncomingReviewRecord {
  propertyId: number;
  ota: 'ABB' | 'BKG';
  externalReviewId: string;
  reservationNo?: string | null;
  beds24Ref?: string | null;
  reviewDate: string;
  language?: string | null;
  reviewerName?: string | null;
  reviewerCountry?: string | null;
  overallScore?: number | null;
  scoreScale?: number;
  comments?: string | null;
  positiveText?: string | null;
  negativeText?: string | null;
  cleanliness?: number | null;
  location?: number | null;
  valueScore?: number | null;
  accuracy?: number | null;
  checkinScore?: number | null;
  communicationScore?: number | null;
  comfortScore?: number | null;
  facilitiesScore?: number | null;
  staffScore?: number | null;
  hostReply?: string | null;
  replyDate?: string | null;
}

/**
 * Upserts newly downloaded reviews (including all 9 sub-scores) and automatically triggers
 * background AI Analysis for every property group that received at least 1 new review.
 */
export function ingestDownloadedReviews(
  db: DatabaseSync,
  user: UserSessionInfo,
  items: IncomingReviewRecord[]
): { inserted: number; updated: number; autoTriggeredGroups: string[] } {
  for (const item of items) {
    assertPropertyAccess(user, item.propertyId);
  }
  const affectedPropIds = new Set<number>();
  let inserted = 0;
  let updated = 0;

  db.exec('BEGIN');
  try {
    const checkExists = db.prepare('SELECT id FROM reviews WHERE external_review_id = ?');
    const upsert = db.prepare(
      `INSERT INTO reviews (
         property_id, ota, external_review_id, reservation_no, beds24_ref, review_date,
         language, reviewer_name, reviewer_country, overall_score, score_scale,
         comments, positive_text, negative_text, cleanliness, location, value_score, accuracy,
         checkin_score, communication_score, comfort_score, facilities_score, staff_score,
         host_reply, reply_date, reply_status, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(external_review_id) DO UPDATE SET
         overall_score = COALESCE(excluded.overall_score, reviews.overall_score),
         comments = COALESCE(excluded.comments, reviews.comments),
         positive_text = COALESCE(excluded.positive_text, reviews.positive_text),
         negative_text = COALESCE(excluded.negative_text, reviews.negative_text),
         cleanliness = COALESCE(excluded.cleanliness, reviews.cleanliness),
         location = COALESCE(excluded.location, reviews.location),
         value_score = COALESCE(excluded.value_score, reviews.value_score),
         accuracy = COALESCE(excluded.accuracy, reviews.accuracy),
         checkin_score = COALESCE(excluded.checkin_score, reviews.checkin_score),
         communication_score = COALESCE(excluded.communication_score, reviews.communication_score),
         comfort_score = COALESCE(excluded.comfort_score, reviews.comfort_score),
         facilities_score = COALESCE(excluded.facilities_score, reviews.facilities_score),
         staff_score = COALESCE(excluded.staff_score, reviews.staff_score),
         host_reply = COALESCE(NULLIF(reviews.host_reply, ''), excluded.host_reply),
         reply_date = COALESCE(reviews.reply_date, excluded.reply_date),
         reply_status = CASE WHEN reviews.reply_status = 'replied' THEN 'replied' ELSE excluded.reply_status END,
         updated_at = datetime('now')`
    );

    for (const item of items) {
      assertPropertyAccess(user, item.propertyId);
      const existed = Boolean(checkExists.get(item.externalReviewId));
      const hostReply = item.hostReply?.trim() || null;
      const replyStatus = hostReply ? 'replied' : 'needs_reply';
      upsert.run(
        item.propertyId,
        item.ota,
        item.externalReviewId,
        item.reservationNo ?? null,
        item.beds24Ref ?? null,
        item.reviewDate,
        item.language ?? null,
        item.reviewerName ?? null,
        item.reviewerCountry ?? null,
        item.overallScore ?? null,
        item.scoreScale ?? (item.ota === 'BKG' ? 10 : 5),
        item.comments ?? null,
        item.positiveText ?? null,
        item.negativeText ?? null,
        item.cleanliness ?? null,
        item.location ?? null,
        item.valueScore ?? null,
        item.accuracy ?? null,
        item.checkinScore ?? null,
        item.communicationScore ?? null,
        item.comfortScore ?? null,
        item.facilitiesScore ?? null,
        item.staffScore ?? null,
        hostReply,
        item.replyDate ?? null,
        replyStatus
      );
      if (existed) {
        updated++;
      } else {
        inserted++;
        affectedPropIds.add(item.propertyId);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Auto-trigger AI Analysis in background for every property group with newly downloaded reviews
  const autoTriggeredGroups: string[] = [];
  if (affectedPropIds.size > 0) {
    const props = getScopedProperties(db, user).filter((p) => affectedPropIds.has(p.id));
    const affectedCodes = new Set(props.map((p) => p.code));
    for (const g of REVIEW_GROUPS) {
      if (g.codes.some((c) => affectedCodes.has(c))) {
        autoTriggeredGroups.push(g.id);
        void analyzePropertyGroupReviews(db, user, g.id).catch(() => {
          // non-fatal background auto-analysis
        });
      }
    }
    refreshAllPipelineHealth(db);
    emitAppEvent({ type: 'reviews_updated' });
  }

  return { inserted, updated, autoTriggeredGroups };
}
