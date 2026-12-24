import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import type { PropertyAvailabilityRule, PropertyAvailabilityRulesMap } from '../types';
import {
  fetchBeds24ActiveBookingDatesForRoom,
  isBeds24Configured,
  pushBeds24RoomCalendarEntries,
  type Beds24CalendarEntry,
} from './beds24';
import {
  AVAILABILITY_MAX_HORIZON_DAYS,
  AVAILABILITY_MIN_PRICE_JPY,
  readSettings,
  updateSettings,
} from './settings';

const JST_OFFSET_MS = 9 * 3_600_000;
const MAX_CATCHUP_DAYS = 14;
const MAX_CHUNK_DAYS = 365;

export interface AvailabilityWindowRunResult {
  propertyCode: string;
  propertyName: string;
  appliedDateJst: string;
  openedDates: string[];
  skippedBookedDates: string[];
  closedRange: { from: string; to: string } | null;
  summary: string;
  dryRun?: boolean;
}

export interface AvailabilityWindowDeps {
  pushCalendar?: (roomId: number, calendar: Beds24CalendarEntry[]) => Promise<void>;
  fetchBookedDates?: (roomId: number, startDate: string, endDate: string) => Promise<Set<string>>;
  nowMs?: number;
}

export function getJstDateString(nowMs = Date.now()): string {
  return new Date(nowMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}

export function getJstTimeParts(nowMs = Date.now()): { dateJst: string; hour: number; minute: number } {
  const jst = new Date(nowMs + JST_OFFSET_MS);
  return {
    dateJst: jst.toISOString().slice(0, 10),
    hour: jst.getUTCHours(),
    minute: jst.getUTCMinutes(),
  };
}

export function addDaysToYmd(ymd: string, deltaDays: number): string {
  const ms = Date.parse(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new Error(`Invalid YYYY-MM-DD date: ${ymd}`);
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export function diffDaysYmd(fromYmd: string, toYmd: string): number {
  const a = Date.parse(`${fromYmd}T00:00:00Z`);
  const b = Date.parse(`${toYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Splits a `[from, to]` inclusive date range into chunks of at most `maxDays` days
 * so Beds24 `POST /inventory/rooms/calendar` stays well within single-range limits.
 */
export function chunkDateRange(from: string, to: string, maxDays = MAX_CHUNK_DAYS): Array<{ from: string; to: string }> {
  if (from > to) return [];
  const chunks: Array<{ from: string; to: string }> = [];
  let cursor = from;
  while (cursor <= to) {
    const chunkEnd = addDaysToYmd(cursor, maxDays - 1);
    const actualEnd = chunkEnd < to ? chunkEnd : to;
    chunks.push({ from: cursor, to: actualEnd });
    cursor = addDaysToYmd(actualEnd, 1);
  }
  return chunks;
}

/**
 * Computes the exact dates to open (roll-in) and close (`Inventory = 0`) for a property rule.
 * - Open window: `[todayJst .. todayJst + windowDays - 1]` (inclusive, `windowDays` nights).
 * - Closure range: `[todayJst + windowDays .. todayJst + 730]` (full 2-year Beds24 max horizon).
 * - Newly rolled-in dates: if `lastAppliedDateJst < todayJst`, dates from
 *   `prevLastOpen + 1` through `currLastOpen` (capped at `MAX_CATCHUP_DAYS` to prevent mass overwrites
 *   after a long pause). On initial apply (`lastAppliedDateJst == null`), leaves active window days
 *   untouched and immediately closes `[windowDays .. 730]`.
 */
export function computeAvailabilityWindowPlan(
  todayJst: string,
  rule: Pick<PropertyAvailabilityRule, 'windowDays' | 'lastAppliedDateJst'>
): {
  lastOpenDate: string;
  rollInDates: string[];
  closeRange: { from: string; to: string } | null;
} {
  const windowDays = Math.max(1, Math.min(AVAILABILITY_MAX_HORIZON_DAYS, Math.round(rule.windowDays)));
  const lastOpenDate = addDaysToYmd(todayJst, windowDays - 1);

  const rollInDates: string[] = [];
  if (rule.lastAppliedDateJst && rule.lastAppliedDateJst < todayJst) {
    const daysElapsed = diffDaysYmd(rule.lastAppliedDateJst, todayJst);
    const effectiveDays = Math.min(Math.max(1, daysElapsed), MAX_CATCHUP_DAYS);
    const firstRollIn = addDaysToYmd(lastOpenDate, -(effectiveDays - 1));
    for (let i = 0; i < effectiveDays; i++) {
      const d = addDaysToYmd(firstRollIn, i);
      if (d >= todayJst && d <= lastOpenDate) {
        rollInDates.push(d);
      }
    }
  }

  const closeFrom = addDaysToYmd(todayJst, windowDays);
  const closeTo = addDaysToYmd(todayJst, AVAILABILITY_MAX_HORIZON_DAYS);
  const closeRange =
    windowDays >= AVAILABILITY_MAX_HORIZON_DAYS || closeFrom > closeTo
      ? null
      : { from: closeFrom, to: closeTo };

  return { lastOpenDate, rollInDates, closeRange };
}

function getLocalBookedDates(db: DatabaseSync, propertyId: number, dates: string[]): Set<string> {
  const occupied = new Set<string>();
  if (dates.length === 0) return occupied;
  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];
  const rows = db
    .prepare(
      `SELECT checkin, checkout
       FROM reservations
       WHERE property_id = ?
         AND status = 'confirmed'
         AND checkin <= ?
         AND checkout > ?`
    )
    .all(propertyId, maxDate, minDate) as Array<{ checkin: string; checkout: string }>;

  for (const r of rows) {
    for (const d of dates) {
      if (r.checkin <= d && r.checkout > d) {
        occupied.add(d);
      }
    }
  }
  return occupied;
}

/**
 * Applies the rolling availability window (`Inventory = 0` past Day N through Day 730,
 * plus `Inventory = 1` + `rollInPriceJpy` on unbooked newly rolled-in days) for one property.
 */
export async function applyAvailabilityWindowForProperty(
  db: DatabaseSync,
  propertyCode: string,
  actorEmail: string,
  deps: AvailabilityWindowDeps = {}
): Promise<AvailabilityWindowRunResult> {
  const settings = readSettings(db);
  const rules: PropertyAvailabilityRulesMap = { ...(settings.property_availability_rules || {}) };
  const rule = rules[propertyCode];
  if (!rule) {
    throw new Error(`No availability rule configured for ${propertyCode}.`);
  }
  if (!rule.windowDays || rule.windowDays < 1 || rule.windowDays > AVAILABILITY_MAX_HORIZON_DAYS) {
    throw new Error(`Availability window must be between 1 and ${AVAILABILITY_MAX_HORIZON_DAYS} days.`);
  }
  if (!rule.rollInPriceJpy || rule.rollInPriceJpy < AVAILABILITY_MIN_PRICE_JPY) {
    throw new Error(`Roll-in price must be at least ¥${AVAILABILITY_MIN_PRICE_JPY.toLocaleString('en-US')}.`);
  }
  if (!settings.pricing_write_on) {
    throw new Error('Live Pricing Upload is OFF (Safe Preview). Enable it in Settings → Operations first.');
  }

  const prop = db
    .prepare('SELECT id, code, name_en, beds24_room_id FROM properties WHERE code = ? AND active = 1')
    .get(propertyCode) as
    | { id: number; code: string; name_en: string; beds24_room_id: string | null }
    | undefined;
  if (!prop) {
    throw new Error(`Active property not found: ${propertyCode}`);
  }
  const roomId = prop.beds24_room_id ? Number(prop.beds24_room_id) : NaN;
  if (!Number.isFinite(roomId) || roomId <= 0) {
    throw new Error(`${prop.name_en} is missing its Beds24 room ID.`);
  }

  const nowMs = deps.nowMs ?? Date.now();
  const todayJst = getJstDateString(nowMs);
  const plan = computeAvailabilityWindowPlan(todayJst, rule);

  const pushCalendar = deps.pushCalendar ?? pushBeds24RoomCalendarEntries;
  const fetchBooked = deps.fetchBookedDates ?? fetchBeds24ActiveBookingDatesForRoom;

  const openedDates: string[] = [];
  const skippedBookedDates: string[] = [];
  const entries: Beds24CalendarEntry[] = [];

  if (plan.rollInDates.length > 0) {
    const localBooked = getLocalBookedDates(db, prop.id, plan.rollInDates);
    const liveBooked = await fetchBooked(
      roomId,
      plan.rollInDates[0],
      plan.rollInDates[plan.rollInDates.length - 1]
    );
    for (const d of plan.rollInDates) {
      if (localBooked.has(d) || liveBooked.has(d)) {
        skippedBookedDates.push(d);
      } else {
        openedDates.push(d);
        entries.push({
          from: d,
          to: d,
          numAvail: 1,
          price1: Math.round(rule.rollInPriceJpy),
        });
      }
    }
  }

  if (plan.closeRange) {
    const chunks = chunkDateRange(plan.closeRange.from, plan.closeRange.to);
    for (const chunk of chunks) {
      entries.push({
        from: chunk.from,
        to: chunk.to,
        numAvail: 0,
      });
    }
  }

  const nowIso = new Date(nowMs).toISOString();
  try {
    await pushCalendar(roomId, entries);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const nextRules: PropertyAvailabilityRulesMap = {
      ...readSettings(db).property_availability_rules,
      [propertyCode]: {
        ...rule,
        lastAppliedAt: nowIso,
        lastError: msg.slice(0, 200),
      },
    };
    updateSettings(db, { property_availability_rules: nextRules }, actorEmail);
    throw err;
  }

  const parts: string[] = [];
  if (openedDates.length > 0) {
    const openLabel =
      openedDates.length === 1
        ? openedDates[0]
        : `${openedDates[0]}→${openedDates[openedDates.length - 1]}`;
    parts.push(`Opened ${openLabel} (¥${Math.round(rule.rollInPriceJpy).toLocaleString('en-US')})`);
  }
  if (skippedBookedDates.length > 0) {
    parts.push(`Kept booked ${skippedBookedDates.join(', ')}`);
  }
  if (plan.closeRange) {
    parts.push(`Closed ${plan.closeRange.from}→${plan.closeRange.to}`);
  }
  const summary = parts.join(' · ') || `Window ${rule.windowDays}d verified`;

  const freshRules: PropertyAvailabilityRulesMap = {
    ...readSettings(db).property_availability_rules,
    [propertyCode]: {
      ...rule,
      lastAppliedDateJst: todayJst,
      lastAppliedAt: nowIso,
      lastResult: summary,
      lastError: null,
    },
  };
  updateSettings(db, { property_availability_rules: freshRules }, actorEmail);

  recordAudit(db, actorEmail, 'apply_availability_window', 'property', prop.id, null, {
    propertyCode,
    windowDays: rule.windowDays,
    rollInPriceJpy: rule.rollInPriceJpy,
    openedDates,
    skippedBookedDates,
    closeRange: plan.closeRange,
  });

  return {
    propertyCode,
    propertyName: prop.name_en,
    appliedDateJst: todayJst,
    openedDates,
    skippedBookedDates,
    closedRange: plan.closeRange,
    summary,
  };
}

/**
 * Runs once per day at/after 00:05 JST for every property with `enabled === true`
 * that has not yet been applied today (`lastAppliedDateJst !== todayJst`).
 * Skips cleanly when `pricing_write_on` is OFF or Beds24 is not configured.
 */
export async function maybeRunDailyAvailabilityWindows(
  db: DatabaseSync,
  deps: AvailabilityWindowDeps = {}
): Promise<AvailabilityWindowRunResult[]> {
  const nowMs = deps.nowMs ?? Date.now();
  const { dateJst, hour, minute } = getJstTimeParts(nowMs);
  if (hour === 0 && minute < 5) return [];

  const settings = readSettings(db);
  if (!settings.pricing_write_on) return [];
  if (!deps.pushCalendar && !isBeds24Configured()) return [];

  const rules = settings.property_availability_rules || {};
  const results: AvailabilityWindowRunResult[] = [];

  for (const [code, rule] of Object.entries(rules)) {
    if (!rule?.enabled) continue;
    if (rule.lastAppliedDateJst === dateJst) continue;
    if (!rule.rollInPriceJpy || rule.rollInPriceJpy < AVAILABILITY_MIN_PRICE_JPY) continue;
    try {
      const res = await applyAvailabilityWindowForProperty(db, code, 'auto-scheduler', deps);
      results.push(res);
    } catch {
      // Error is already persisted on rule.lastError for visibility in Settings → Availability
    }
  }

  return results;
}
