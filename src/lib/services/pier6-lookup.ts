import type { DatabaseSync } from 'node:sqlite';
import { getServiceAccountAccessToken, resolveServiceAccountPath } from './sheets-client';

export const PIER6_LOOKUP_SHEET_ID =
  process.env.PIER6_LOOKUP_SHEET_ID || '1jWl1M2L3h_JEAPeJ9Vs8A0ABOrC8LddP6I1dyN5jji4';
export const PIER6_LOOKUP_TAB = 'Res_Lookup';
export const PIER6_LOOKUP_INTERVAL_MS = 15 * 60_000;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

const globalForPier6Lookup = globalThis as unknown as {
  __strPier6LookupInFlight?: boolean;
  __strPier6LookupLastAtMs?: number;
};

export type Pier6LookupRow = [string, number];

/**
 * Builds privacy-minimal [ReservationNo, GuestCount] rows for active confirmed PIER6 bookings.
 * Keeps bookings until 10:00 AM JST on their checkout date; at/after 10:00 AM JST on checkout
 * date they are excluded (`checkout > todayJst`). Strictly Columns A & B only — zero PII.
 */
export function buildPier6ResLookupRows(db: DatabaseSync, nowMs = Date.now()): Pier6LookupRow[] {
  const jstNow = new Date(nowMs + JST_OFFSET_MS);
  const todayJst = jstNow.toISOString().slice(0, 10);
  const pastCheckoutCutoff = jstNow.getUTCHours() >= 10;
  const checkoutCond = pastCheckoutCutoff ? 'r.checkout > ?' : 'r.checkout >= ?';

  const rawRows = db
    .prepare(
      `SELECT r.reservation_no, r.beds24_ref, r.adults, r.children, r.act_ttl
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE upper(p.code) LIKE 'PIER6%'
         AND r.status = 'confirmed'
         AND ${checkoutCond}
       ORDER BY r.checkin ASC, r.id ASC`
    )
    .all(todayJst) as Array<{
    reservation_no: string | null;
    beds24_ref: string | null;
    adults: number | null;
    children: number | null;
    act_ttl: number | null;
  }>;

  const seen = new Set<string>();
  const out: Pier6LookupRow[] = [];

  for (const r of rawRows) {
    const resNo = String(r.reservation_no || '').trim() || String(r.beds24_ref || '').trim();
    if (!resNo || seen.has(resNo)) continue;
    seen.add(resNo);

    const rawGuests =
      r.act_ttl !== null && Number.isFinite(Number(r.act_ttl)) && Number(r.act_ttl) > 0
        ? Number(r.act_ttl)
        : Number(r.adults || 0) + Number(r.children || 0);
    const guestCount = Math.max(1, Math.round(rawGuests));
    out.push([resNo, guestCount]);
  }

  return out;
}

async function replaceResLookupRowsViaSheetsApi(
  saPath: string,
  spreadsheetId: string,
  rows: Pier6LookupRow[]
): Promise<void> {
  const token = await getServiceAccountAccessToken(saPath);
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  // 1. Clear A2:B only — keep Row 1 header ("Reservaton No" | "Guest No") intact
  const clearRange = encodeURIComponent(`'${PIER6_LOOKUP_TAB}'!A2:B`);
  const clearRes = await fetch(`${base}/values/${clearRange}:clear`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(20_000),
  });
  if (!clearRes.ok) {
    const errTxt = await clearRes.text().catch(() => '');
    throw new Error(`Res_Lookup clear failed (${clearRes.status}): ${errTxt.slice(0, 200)}`);
  }

  // 2. Write all active PIER6 rows in one atomic batch using RAW so IDs stay exact strings & counts stay integers
  if (rows.length > 0) {
    const endRow = rows.length + 1;
    const writeRange = encodeURIComponent(`'${PIER6_LOOKUP_TAB}'!A2:B${endRow}`);
    const updRes = await fetch(`${base}/values/${writeRange}?valueInputOption=RAW`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        range: `'${PIER6_LOOKUP_TAB}'!A2:B${endRow}`,
        majorDimension: 'ROWS',
        values: rows,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!updRes.ok) {
      const errTxt = await updRes.text().catch(() => '');
      throw new Error(`Res_Lookup update failed (${updRes.status}): ${errTxt.slice(0, 200)}`);
    }
  }
}

export interface Pier6SyncResult {
  synced: boolean;
  rowCount: number;
  skippedReason?: string;
}

export async function syncPier6ResLookupSheet(
  db: DatabaseSync,
  options?: {
    nowMs?: number;
    forceLocal?: boolean;
    spreadsheetId?: string;
    writer?: (rows: Pier6LookupRow[]) => Promise<void>;
  }
): Promise<Pier6SyncResult> {
  if (
    !options?.writer &&
    !options?.forceLocal &&
    process.platform !== 'linux' &&
    process.env.STR_ALLOW_LOCAL_MIRROR !== '1'
  ) {
    return { synced: false, rowCount: 0, skippedReason: 'local_preview_disabled' };
  }

  if (globalForPier6Lookup.__strPier6LookupInFlight) {
    return { synced: false, rowCount: 0, skippedReason: 'in_flight' };
  }

  globalForPier6Lookup.__strPier6LookupInFlight = true;
  try {
    const rows = buildPier6ResLookupRows(db, options?.nowMs);
    if (options?.writer) {
      await options.writer(rows);
    } else {
      const saPath = resolveServiceAccountPath();
      if (!saPath) {
        return { synced: false, rowCount: rows.length, skippedReason: 'no_service_account' };
      }
      await replaceResLookupRowsViaSheetsApi(saPath, options?.spreadsheetId || PIER6_LOOKUP_SHEET_ID, rows);
    }
    globalForPier6Lookup.__strPier6LookupLastAtMs = options?.nowMs ?? Date.now();
    return { synced: true, rowCount: rows.length };
  } finally {
    globalForPier6Lookup.__strPier6LookupInFlight = false;
  }
}

/**
 * Throttled 15-minute (or forced on booking change) background sync for PIER6 Res_Lookup.
 * Non-fatal: errors are swallowed so background jobs and booking syncs are never disrupted.
 */
export async function maybeSyncPier6ResLookup(
  db: DatabaseSync,
  options?: { minIntervalMs?: number; force?: boolean; nowMs?: number }
): Promise<Pier6SyncResult> {
  if (process.env.NODE_ENV === 'test' || process.env.STR_DB_PATH?.includes('str-unified-test-')) {
    return { synced: false, rowCount: 0, skippedReason: 'test_env' };
  }
  const nowMs = options?.nowMs ?? Date.now();
  const minIntervalMs = options?.minIntervalMs ?? PIER6_LOOKUP_INTERVAL_MS;
  const lastMs = globalForPier6Lookup.__strPier6LookupLastAtMs ?? 0;

  if (!options?.force && lastMs > 0 && nowMs - lastMs < minIntervalMs) {
    return { synced: false, rowCount: 0, skippedReason: 'throttled' };
  }

  try {
    return await syncPier6ResLookupSheet(db, { nowMs });
  } catch {
    return { synced: false, rowCount: 0, skippedReason: 'error' };
  }
}
