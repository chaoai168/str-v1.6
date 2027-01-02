import type { DatabaseSync } from 'node:sqlite';
import type { UserSessionInfo } from '../types';
import { emitAppEvent } from './events';

export type HomeEventType =
  | 'new_reservation'
  | 'cancelled_reservation'
  | 'cleaning_updated'
  | 'comp_refresh_summary'
  | 'db_integrity_alert'
  | 'pricing_recommendation';

export interface HomeFeedPayload {
  ota?: string;
  otaNo?: string;
  propertyCode?: string;
  propertyName?: string;
  guestName?: string;
  checkin?: string;
  checkout?: string;
  nights?: number;
  guests?: number;
  cleaningGroup?: 'tokinoma' | 'otaru';
  cleaningMonthLabel?: string;
  cleaningSummary?: string;
  compRefreshSummary?: string;
  compRefreshFailed?: string[];
  compRefreshOk?: boolean;
  integritySummary?: string;
  pricingGroupId?: string;
  pricingSignal?: 'raise' | 'trim' | 'gap' | 'floor';
  pricingPeriod?: string;
  pricingStartDate?: string;
  pricingEndDate?: string;
  pricingCurrentPrice?: number;
  pricingTargetPrice?: number;
  pricingSummary?: string;
}

export interface HomeFeedItem {
  id: number;
  eventType: HomeEventType;
  propertyId: number | null;
  reservationId: number | null;
  targetMonth: string | null;
  payload: HomeFeedPayload;
  eventAt: string;
}

export interface CleaningTokinomaRow {
  reservationId: number;
  checkinIso: string;
  checkoutIso: string;
  checkinDay: string;
  checkoutDay: string;
  mmdd: string;
  guestName: string;
  nights: number;
  guests: number;
}

export interface CleaningOtaruRow {
  reservationId: number;
  propertyCode: string;
  unitLabel: string;
  checkinIso: string;
  checkoutIso: string;
  checkinDay: string;
  checkoutDay: string;
  guestName: string;
}

export interface CleaningScheduleResponse {
  selectedMonth: string; // YYYY-MM
  monthNumber: number; // 1..12
  isCurrentMonth: boolean;
  todayIso: string;
  hasTokinoma: boolean;
  hasOtaru: boolean;
  monthTabs: Array<{ key: 'last' | 'this' | 'next'; ym: string; label: string; shortLabel: string }>;
  tokinoma: {
    title: string;
    header: string;
    rows: CleaningTokinomaRow[];
    remainingFromIso: string | null;
    remainingRows: CleaningTokinomaRow[];
    combinedTitle: string | null;
    combinedRows: CleaningTokinomaRow[];
  };
  otaru: {
    title: string;
    rows: CleaningOtaruRow[];
    remainingFromIso: string | null;
    remainingRows: CleaningOtaruRow[];
    combinedTitle: string | null;
    combinedRows: CleaningOtaruRow[];
  };
}

const OTARU_UNIT_LABELS: Record<string, string> = {
  SHIRAKABA: 'シラカバ',
  'PIER6-101': 'P101',
  'PIER6-103': 'P103',
  'PIER6-202': 'P202',
  'PIER6-203': 'P203',
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function isCleaningTrackedProperty(code: string): 'tokinoma' | 'otaru' | null {
  if (code === 'TOKINOMA') return 'tokinoma';
  if (code in OTARU_UNIT_LABELS) return 'otaru';
  return null;
}

function jstCurrentYearMonth(): { year: number; month: number } {
  const jst = new Date(Date.now() + 9 * 3600_000);
  return { year: jst.getUTCFullYear(), month: jst.getUTCMonth() + 1 };
}

function addMonths(year: number, month: number, delta: number): { year: number; month: number; ym: string } {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  return { year: y, month: m, ym: `${y}-${String(m).padStart(2, '0')}` };
}

function mdLabel(iso: string): string {
  const m = parseInt(iso.slice(5, 7), 10);
  const d = parseInt(iso.slice(8, 10), 10);
  return Number.isFinite(m) && Number.isFinite(d) ? `${m}/${d}` : iso.slice(5);
}

function monthScopedDayLabel(iso: string, targetYm: string): string {
  if (iso.slice(0, 7) !== targetYm) {
    return mdLabel(iso);
  }
  const d = parseInt(iso.slice(8, 10), 10);
  return Number.isFinite(d) ? `${d}日` : iso.slice(5);
}

export function getCleaningSchedule(
  db: DatabaseSync,
  user: UserSessionInfo,
  monthParam?: string | null
): CleaningScheduleResponse {
  const { year, month } = jstCurrentYearMonth();
  const todayIso = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const lastM = addMonths(year, month, -1);
  const thisM = addMonths(year, month, 0);
  const nextM = addMonths(year, month, 1);

  let targetYm = thisM.ym;
  if (monthParam === 'last') targetYm = lastM.ym;
  else if (monthParam === 'next') targetYm = nextM.ym;
  else if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) targetYm = monthParam;

  const isCurrentMonth = targetYm === thisM.ym;
  const [ty, tm] = targetYm.split('-').map(Number);
  const monthStart = `${ty}-${String(tm).padStart(2, '0')}-01`;
  const nextStart = addMonths(ty, tm, 1).ym + '-01';
  const nextNextStart = addMonths(ty, tm, 2).ym + '-01';

  const scopedPropIds = user.role === 'owner' ? null : user.allowedPropertyIds;
  const scopeClause =
    scopedPropIds === null
      ? ''
      : scopedPropIds.length > 0
        ? `AND r.property_id IN (${scopedPropIds.map(() => '?').join(',')})`
        : 'AND 1 = 0';
  const scopeArgs = scopedPropIds && scopedPropIds.length > 0 ? scopedPropIds : [];

  type RawTokRow = {
    id: number;
    checkin: string;
    checkout: string;
    nights: number;
    guest_first: string | null;
    guest_last: string | null;
    guests: number;
  };
  type RawOtaruRow = {
    id: number;
    code: string;
    checkin: string;
    checkout: string;
    guest_first: string | null;
    guest_last: string | null;
  };

  const queryTok = (rangeStart: string, rangeEnd: string) =>
    db
      .prepare(
        `SELECT r.id, r.checkin, r.checkout, r.nights, r.guest_first, r.guest_last,
                COALESCE(r.act_ttl, r.adults + r.children + COALESCE(r.infants, 0)) AS guests
         FROM reservations r
         JOIN properties p ON p.id = r.property_id
         WHERE p.code = 'TOKINOMA'
           AND r.status IN ('confirmed', 'archived')
           AND ((r.checkin >= ? AND r.checkin < ?) OR (r.checkout >= ? AND r.checkout < ?))
           ${scopeClause}
         ORDER BY r.checkout ASC, r.checkin ASC, r.id ASC`
      )
      .all(rangeStart, rangeEnd, rangeStart, rangeEnd, ...scopeArgs) as RawTokRow[];

  const otaruCodes = Object.keys(OTARU_UNIT_LABELS);
  const otaruPh = otaruCodes.map(() => '?').join(',');
  const queryOtaru = (rangeStart: string, rangeEnd: string) =>
    db
      .prepare(
        `SELECT r.id, p.code, r.checkin, r.checkout, r.guest_first, r.guest_last
         FROM reservations r
         JOIN properties p ON p.id = r.property_id
         WHERE p.code IN (${otaruPh})
           AND r.status IN ('confirmed', 'archived')
           AND ((r.checkin >= ? AND r.checkin < ?) OR (r.checkout >= ? AND r.checkout < ?))
           ${scopeClause}
         ORDER BY r.checkout ASC, r.checkin ASC, r.id ASC`
      )
      .all(...otaruCodes, rangeStart, rangeEnd, rangeStart, rangeEnd, ...scopeArgs) as RawOtaruRow[];

  const mapTokRow = (r: RawTokRow, multiMonth: boolean): CleaningTokinomaRow => ({
    reservationId: r.id,
    checkinIso: r.checkin,
    checkoutIso: r.checkout,
    checkinDay: multiMonth ? mdLabel(r.checkin) : monthScopedDayLabel(r.checkin, targetYm),
    checkoutDay: multiMonth ? mdLabel(r.checkout) : monthScopedDayLabel(r.checkout, targetYm),
    mmdd: r.checkout.slice(5, 10),
    guestName: `${r.guest_first || ''} ${r.guest_last || ''}`.trim() || 'Guest',
    nights: Math.max(1, r.nights || 1),
    guests: Math.max(1, r.guests || 1),
  });

  const mapOtaruRow = (r: RawOtaruRow, multiMonth: boolean): CleaningOtaruRow => ({
    reservationId: r.id,
    propertyCode: r.code,
    unitLabel: OTARU_UNIT_LABELS[r.code] || r.code,
    checkinIso: r.checkin,
    checkoutIso: r.checkout,
    checkinDay: multiMonth ? mdLabel(r.checkin) : monthScopedDayLabel(r.checkin, targetYm),
    checkoutDay: multiMonth ? mdLabel(r.checkout) : monthScopedDayLabel(r.checkout, targetYm),
    guestName: `${r.guest_first || ''} ${r.guest_last || ''}`.trim() || 'Guest',
  });

  // 1. Single-month rows
  const tokinomaRows: CleaningTokinomaRow[] = queryTok(monthStart, nextStart).map((r) => mapTokRow(r, false));
  const otaruRows: CleaningOtaruRow[] = queryOtaru(monthStart, nextStart).map((r) => mapOtaruRow(r, false));

  // 2. Current-month Remaining & Remaining + Next Month rows (deduplicated across month boundary)
  let tokRemainingFrom: string | null = null;
  let tokRemainingRows: CleaningTokinomaRow[] = [];
  let tokCombinedTitle: string | null = null;
  let tokCombinedRows: CleaningTokinomaRow[] = [];
  let otaruRemainingFrom: string | null = null;
  let otaruRemainingRows: CleaningOtaruRow[] = [];
  let otaruCombinedTitle: string | null = null;
  let otaruCombinedRows: CleaningOtaruRow[] = [];

  if (isCurrentMonth) {
    tokRemainingFrom = todayIso;
    tokRemainingRows = tokinomaRows.filter((r) => r.checkoutIso >= todayIso);
    otaruRemainingFrom = todayIso;
    otaruRemainingRows = otaruRows.filter((r) => r.checkoutIso >= todayIso);

    tokCombinedTitle = `Tokinoma  ${tm}月〜${nextM.month}月`;
    otaruCombinedTitle = `小樽  ${tm}月〜${nextM.month}月`;
    tokCombinedRows = queryTok(monthStart, nextNextStart).map((r) => mapTokRow(r, true));
    otaruCombinedRows = queryOtaru(monthStart, nextNextStart).map((r) => mapOtaruRow(r, true));
  }

  let hasTokinoma = user.role === 'owner';
  let hasOtaru = user.role === 'owner';
  if (scopedPropIds !== null && scopedPropIds.length > 0) {
    const allowedRows = db
      .prepare(`SELECT code FROM properties WHERE id IN (${scopedPropIds.map(() => '?').join(',')})`)
      .all(...scopedPropIds) as Array<{ code: string }>;
    const allowedCodes = new Set(allowedRows.map((r) => r.code));
    hasTokinoma = allowedCodes.has('TOKINOMA');
    hasOtaru = otaruCodes.some((c) => allowedCodes.has(c));
  }

  return {
    selectedMonth: targetYm,
    monthNumber: tm,
    isCurrentMonth,
    todayIso,
    hasTokinoma,
    hasOtaru,
    monthTabs: [
      { key: 'last', ym: lastM.ym, label: SHORT_MONTHS[lastM.month - 1], shortLabel: SHORT_MONTHS[lastM.month - 1] },
      { key: 'this', ym: thisM.ym, label: SHORT_MONTHS[thisM.month - 1], shortLabel: SHORT_MONTHS[thisM.month - 1] },
      { key: 'next', ym: nextM.ym, label: SHORT_MONTHS[nextM.month - 1], shortLabel: SHORT_MONTHS[nextM.month - 1] },
    ],
    tokinoma: {
      title: `Tokinoma  ${tm}月`,
      header: `${tm}月 アウト日`,
      rows: tokinomaRows,
      remainingFromIso: tokRemainingFrom,
      remainingRows: tokRemainingRows,
      combinedTitle: tokCombinedTitle,
      combinedRows: tokCombinedRows,
    },
    otaru: {
      title: `小樽  ${tm}月`,
      rows: otaruRows,
      remainingFromIso: otaruRemainingFrom,
      remainingRows: otaruRemainingRows,
      combinedTitle: otaruCombinedTitle,
      combinedRows: otaruCombinedRows,
    },
  };
}

export function recordHomeFeedEvent(
  db: DatabaseSync,
  input: {
    eventType: HomeEventType;
    dedupKey: string;
    propertyId?: number | null;
    reservationId?: number | null;
    targetMonth?: string | null;
    payload: HomeFeedPayload;
    eventAt?: string;
  }
): boolean {
  const res = db
    .prepare(
      `INSERT INTO home_feed_items (
         event_type, dedup_key, property_id, reservation_id, target_month, payload_json, status, event_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
       ON CONFLICT(dedup_key) DO NOTHING`
    )
    .run(
      input.eventType,
      input.dedupKey,
      input.propertyId ?? null,
      input.reservationId ?? null,
      input.targetMonth ?? null,
      JSON.stringify(input.payload),
      input.eventAt || new Date().toISOString()
    );
  return Number(res.changes || 0) > 0;
}

function seedRecentHomeFeedIfEmpty(db: DatabaseSync): void {
  const existing = (db.prepare('SELECT COUNT(*) AS c FROM home_feed_items').get() as { c: number }).c;
  if (existing > 0) return;

  const cutoff14 = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const recentConfirmed = db
    .prepare(
      `SELECT r.id, r.property_id, p.code, p.name_en, r.ota, r.reservation_no, r.beds24_ref,
              r.guest_first, r.guest_last, r.checkin, r.checkout, r.nights,
              COALESCE(r.act_ttl, r.adults + r.children) AS guests,
              COALESCE(r.received_at, r.modified_at, r.synced_at) AS ts
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.status = 'confirmed'
         AND COALESCE(r.received_at, r.modified_at, r.synced_at) >= ?
       ORDER BY ts DESC
       LIMIT 20`
    )
    .all(cutoff14) as Array<{
    id: number;
    property_id: number;
    code: string;
    name_en: string;
    ota: string;
    reservation_no: string;
    beds24_ref: string | null;
    guest_first: string | null;
    guest_last: string | null;
    checkin: string;
    checkout: string;
    nights: number;
    guests: number;
    ts: string;
  }>;

  for (const r of recentConfirmed) {
    const guestName = `${r.guest_first || ''} ${r.guest_last || ''}`.trim() || 'Guest';
    recordHomeFeedEvent(db, {
      eventType: 'new_reservation',
      dedupKey: `new_res:${r.id}`,
      propertyId: r.property_id,
      reservationId: r.id,
      payload: {
        ota: r.ota,
        otaNo: r.reservation_no || r.beds24_ref || String(r.id),
        propertyCode: r.code,
        propertyName: r.name_en,
        guestName,
        checkin: r.checkin,
        checkout: r.checkout,
        nights: Math.max(1, r.nights || 1),
        guests: Math.max(1, r.guests || 1),
      },
      eventAt: r.ts,
    });
  }

  const recentCancelled = db
    .prepare(
      `SELECT r.id, r.property_id, p.code, p.name_en, r.ota, r.reservation_no, r.beds24_ref,
              r.guest_first, r.guest_last, r.checkin, r.checkout, r.nights,
              COALESCE(r.act_ttl, r.adults + r.children) AS guests,
              COALESCE(r.cancelled_at, r.modified_at, r.synced_at) AS ts
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.status = 'cancelled'
         AND COALESCE(r.cancelled_at, r.modified_at, r.synced_at) >= ?
       ORDER BY ts DESC
       LIMIT 15`
    )
    .all(cutoff14) as Array<{
    id: number;
    property_id: number;
    code: string;
    name_en: string;
    ota: string;
    reservation_no: string;
    beds24_ref: string | null;
    guest_first: string | null;
    guest_last: string | null;
    checkin: string;
    checkout: string;
    nights: number;
    guests: number;
    ts: string;
  }>;

  for (const r of recentCancelled) {
    const guestName = `${r.guest_first || ''} ${r.guest_last || ''}`.trim() || 'Guest';
    recordHomeFeedEvent(db, {
      eventType: 'cancelled_reservation',
      dedupKey: `cancel_res:${r.id}`,
      propertyId: r.property_id,
      reservationId: r.id,
      payload: {
        ota: r.ota,
        otaNo: r.reservation_no || r.beds24_ref || String(r.id),
        propertyCode: r.code,
        propertyName: r.name_en,
        guestName,
        checkin: r.checkin,
        checkout: r.checkout,
        nights: Math.max(1, r.nights || 1),
        guests: Math.max(1, r.guests || 1),
      },
      eventAt: r.ts,
    });
  }
}

export function listHomeFeed(db: DatabaseSync, user: UserSessionInfo): HomeFeedItem[] {
  seedRecentHomeFeedIfEmpty(db);

  const scopedPropIds = user.role === 'owner' ? null : user.allowedPropertyIds;
  const scopeClause =
    scopedPropIds === null
      ? ''
      : scopedPropIds.length > 0
        ? `AND (property_id IS NULL OR property_id IN (${scopedPropIds.map(() => '?').join(',')}))`
        : 'AND 1 = 0';
  const scopeArgs = scopedPropIds && scopedPropIds.length > 0 ? scopedPropIds : [];

  const rows = db
    .prepare(
      `SELECT id, event_type, property_id, reservation_id, target_month, payload_json, event_at
       FROM home_feed_items
       WHERE status = 'open'
         ${scopeClause}
       ORDER BY event_at DESC, id DESC
       LIMIT 100`
    )
    .all(...scopeArgs) as Array<{
    id: number;
    event_type: HomeEventType;
    property_id: number | null;
    reservation_id: number | null;
    target_month: string | null;
    payload_json: string;
    event_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    eventType: r.event_type,
    propertyId: r.property_id,
    reservationId: r.reservation_id,
    targetMonth: r.target_month,
    payload: JSON.parse(r.payload_json) as HomeFeedPayload,
    eventAt: r.event_at,
  }));
}

export function markHomeFeedDone(db: DatabaseSync, user: UserSessionInfo, id: number): void {
  const row = db
    .prepare('SELECT property_id FROM home_feed_items WHERE id = ?')
    .get(id) as { property_id: number | null } | undefined;
  if (!row) return;
  if (row.property_id === null && user.role !== 'owner') {
    throw new Error('Forbidden');
  }
  if (row.property_id !== null && user.role !== 'owner' && !user.allowedPropertyIds.includes(row.property_id)) {
    throw new Error('Forbidden');
  }
  db.prepare(`UPDATE home_feed_items SET status = 'done', done_at = datetime('now') WHERE id = ?`).run(id);
  emitAppEvent({ type: 'sync_completed' });
}
