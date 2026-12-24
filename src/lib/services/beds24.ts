import type { DatabaseSync } from 'node:sqlite';
import { STAGE_KEYS } from '../types';
import { emitAppEvent } from './events';
import { refreshAllPipelineHealth } from './health';
import { consolidateCanonicalProperties } from './import-legacy';
import { scheduleInstantMirrorUpdate } from './mirror';
import { maybeSyncPier6ResLookup } from './pier6-lookup';
import { isCleaningTrackedProperty, recordHomeFeedEvent } from './ops';
import { getDefaultRnrPropertyIds, readSettings } from './settings';
import {
  autoArchiveCompletedReservations,
  parseBeds24Financials,
  resolveGuestLanguage,
  retireStaleEnquiries,
} from './staging';

const BEDS24_BASE_URL = 'https://beds24.com/api/v2';

export interface Beds24SendResult {
  status: 'sent' | 'check' | 'failed';
  beds24MessageId: string | null;
  mode: 'SHADOW_SAFE' | 'LIVE_MANUAL';
  detail: string;
}

export interface Beds24VerifyResult {
  confirmedDelivered: boolean;
  beds24MessageId: string | null;
  detail: string;
}

export interface Beds24SyncSummary {
  mode: 'SHADOW_SAFE' | 'LIVE';
  propertiesSynced: number;
  bookingsChecked: number;
  messagesChecked: number;
  updated: number;
  detail: string;
}

interface TokenCache {
  token: string;
  expiresAtMs: number;
}

const globalForB24 = globalThis as unknown as {
  __strB24Token?: TokenCache;
  __strB24PriceToken?: TokenCache;
};

export function isBeds24Configured(): boolean {
  return Boolean(process.env.BEDS24_REFRESH_TOKEN && process.env.BEDS24_REFRESH_TOKEN.trim().length > 10);
}

async function getBeds24AccessToken(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && globalForB24.__strB24Token && globalForB24.__strB24Token.expiresAtMs - 300_000 > now) {
    return globalForB24.__strB24Token.token;
  }

  const refreshToken = process.env.BEDS24_REFRESH_TOKEN?.trim();
  if (!refreshToken) {
    throw new Error('Missing BEDS24_REFRESH_TOKEN in /Users/greenforblue/dev/str-v1.5/.env.local');
  }

  const res = await fetch(`${BEDS24_BASE_URL}/authentication/token`, {
    method: 'GET',
    headers: { refreshToken, accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    throw new Error(`Beds24 token exchange failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { token?: string; expiresIn?: number };
  if (!data.token) {
    throw new Error('Beds24 token response missing access token');
  }
  globalForB24.__strB24Token = {
    token: data.token,
    expiresAtMs: now + Math.max(300, Number(data.expiresIn || 3600)) * 1000,
  };
  return data.token;
}

/**
 * Dedicated inventory-write token for `Push B24` (`BEDS24_PRICE_REFRESH_TOKEN` with `write:inventory`),
 * falling back to `BEDS24_REFRESH_TOKEN` so guest messaging and price uploads stay cleanly isolated.
 */
async function getBeds24PriceAccessToken(forceRefresh = false): Promise<string> {
  const priceRt = process.env.BEDS24_PRICE_REFRESH_TOKEN?.trim();
  if (!priceRt) return getBeds24AccessToken(forceRefresh);

  const now = Date.now();
  if (!forceRefresh && globalForB24.__strB24PriceToken && globalForB24.__strB24PriceToken.expiresAtMs - 300_000 > now) {
    return globalForB24.__strB24PriceToken.token;
  }

  const res = await fetch(`${BEDS24_BASE_URL}/authentication/token`, {
    method: 'GET',
    headers: { refreshToken: priceRt, accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    throw new Error(`Beds24 price token exchange failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { token?: string; expiresIn?: number };
  if (!data.token) {
    throw new Error('Beds24 price token response missing access token');
  }
  globalForB24.__strB24PriceToken = {
    token: data.token,
    expiresAtMs: now + Math.max(300, Number(data.expiresIn || 3600)) * 1000,
  };
  return data.token;
}

async function beds24GetAllPages(
  initialUrl: string,
  maxPages = 30,
  minCreditsRemaining = 35
): Promise<Array<Record<string, unknown>>> {
  let url: string | null = initialUrl;
  const seen = new Set<string>();
  const rows: Array<Record<string, unknown>> = [];
  let pageCount = 0;

  while (url && pageCount < maxPages) {
    if (seen.has(url)) break;
    seen.add(url);
    pageCount++;

    let token = await getBeds24AccessToken(false);
    let res = await fetch(url, {
      method: 'GET',
      headers: { token, accept: 'application/json' },
      signal: AbortSignal.timeout(25000),
    });

    if (res.status === 401) {
      token = await getBeds24AccessToken(true);
      res = await fetch(url, {
        method: 'GET',
        headers: { token, accept: 'application/json' },
        signal: AbortSignal.timeout(25000),
      });
    }

    const remaining = res.headers.get('x-five-min-limit-remaining');
    if (remaining !== null && remaining !== '' && Number(remaining) < minCreditsRemaining) {
      throw new Error(`Beds24 API credits low (${remaining} remaining); stopped safely.`);
    }

    if (!res.ok) {
      throw new Error(`Beds24 GET failed (HTTP ${res.status})`);
    }

    const payload = (await res.json()) as {
      data?: Array<Record<string, unknown>>;
      pages?: { nextPageExists?: boolean; nextPageLink?: string };
    };
    if (Array.isArray(payload.data)) {
      rows.push(...payload.data);
    }

    const next = payload.pages?.nextPageExists ? String(payload.pages.nextPageLink || '') : '';
    url = next && next.startsWith(`${BEDS24_BASE_URL}/`) ? next : null;
  }

  return rows;
}

function mapOtaCode(rawChannel: unknown, rawApiSource: unknown): string {
  const s = `${String(rawChannel || '')} ${String(rawApiSource || '')}`.toLowerCase();
  if (s.includes('airbnb')) return 'ABB';
  if (s.includes('booking')) return 'BKG';
  if (s.includes('agoda')) return 'AGD';
  if (s.includes('expedia')) return 'EXP';
  return 'DIR';
}

function detectRegion(name: string): string {
  const s = name.toLowerCase();
  if (s.includes('pier') || s.includes('otaru') || s.includes('shirakaba')) return 'Otaru';
  if (s.includes('tokinoma') || s.includes('furano')) return 'Furano';
  return 'Sapporo';
}

/**
 * Live manual Beds24 v2 guest message dispatch.
 * Enforces placeholder block, Settings Safety gate (write_on + send_mode),
 * and strict uncertain-outcome classification (never auto-retries after timeout/5xx).
 */
export async function dispatchGuestMessage(
  db: DatabaseSync,
  input: {
    beds24BookingId: string;
    body: string;
    idempotencyKey: string;
  }
): Promise<Beds24SendResult> {
  if (/\{\{[^}]+\}\}|\[(?:DOOR CODE|WIFI)\]|\[HOST TO CONFIRM[^\]]*\]/i.test(input.body)) {
    return {
      status: 'failed',
      beds24MessageId: null,
      mode: 'SHADOW_SAFE',
      detail: 'Blocked: message contains an unresolved template or [HOST TO CONFIRM] placeholder.',
    };
  }

  const settings = readSettings(db);
  if (!settings.write_on || settings.send_mode === 'SHADOW_SAFE') {
    return {
      status: 'failed',
      beds24MessageId: null,
      mode: 'SHADOW_SAFE',
      detail: 'Read-only mode: sending and updates are disabled.',
    };
  }

  if (!isBeds24Configured()) {
    return {
      status: 'failed',
      beds24MessageId: null,
      mode: 'LIVE_MANUAL',
      detail: 'Beds24 connection token is not configured.',
    };
  }

  const payload = [{ bookingId: String(input.beds24BookingId), message: input.body }];

  try {
    let token = await getBeds24AccessToken(false);
    let res = await fetch(`${BEDS24_BASE_URL}/bookings/messages`, {
      method: 'POST',
      headers: {
        token,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });

    if (res.status === 401) {
      token = await getBeds24AccessToken(true);
      res = await fetch(`${BEDS24_BASE_URL}/bookings/messages`, {
        method: 'POST',
        headers: {
          token,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      });
    }

    const rawText = await res.text();

    if (res.status === 401 || res.status === 403) {
      return {
        status: 'failed',
        beds24MessageId: null,
        mode: 'LIVE_MANUAL',
        detail: `Beds24 rejected sending (HTTP ${res.status} — check message-send permission on token).`,
      };
    }

    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      return {
        status: 'check',
        beds24MessageId: null,
        mode: 'LIVE_MANUAL',
        detail: `Uncertain delivery (HTTP ${res.status}) — verify thread before retrying.`,
      };
    }

    if (!res.ok) {
      return {
        status: 'failed',
        beds24MessageId: null,
        mode: 'LIVE_MANUAL',
        detail: `Beds24 send failed (HTTP ${res.status}): ${rawText.slice(0, 160)}`,
      };
    }

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        status: 'check',
        beds24MessageId: null,
        mode: 'LIVE_MANUAL',
        detail: 'Beds24 returned unreadable response — verify thread before retrying.',
      };
    }

    const first = Array.isArray(parsed)
      ? (parsed[0] as Record<string, unknown> | undefined)
      : (parsed as Record<string, unknown> | null);

    if (first && (first.success === false || first.errors)) {
      const errTxt = typeof first.errors === 'string' ? first.errors : JSON.stringify(first.errors || first);
      return {
        status: 'failed',
        beds24MessageId: null,
        mode: 'LIVE_MANUAL',
        detail: `Beds24 declined message: ${errTxt.slice(0, 160)}`,
      };
    }

    const nestedNew = (first?.new as Record<string, unknown> | undefined) || undefined;
    const rawId = first?.id ?? nestedNew?.id ?? null;
    const msgId = rawId !== null && rawId !== undefined && String(rawId).trim() !== ''
      ? String(rawId).trim()
      : `local:${input.idempotencyKey}`;

    return {
      status: 'sent',
      beds24MessageId: msgId,
      mode: 'LIVE_MANUAL',
      detail: 'Delivered to guest via Beds24.',
    };
  } catch (error) {
    return {
      status: 'check',
      beds24MessageId: null,
      mode: 'LIVE_MANUAL',
      detail: `Uncertain delivery (${error instanceof Error ? error.message : 'network timeout'}) — verify thread before retrying.`,
    };
  }
}

export async function verifyUncertainMessageDelivery(
  db: DatabaseSync,
  input: {
    reservationId: number;
    beds24BookingId: string;
    expectedBody: string;
    sinceIso?: string | null;
  }
): Promise<Beds24VerifyResult> {
  const checkedLive = isBeds24Configured() && Boolean(input.beds24BookingId?.trim());
  if (checkedLive) {
    const bookingId = input.beds24BookingId.trim();
    try {
      // Manual verify has priority over background syncs (allow down to 5 credits remaining)
      const liveMsgs = await beds24GetAllPages(
        `${BEDS24_BASE_URL}/bookings/messages?bookingId=${encodeURIComponent(bookingId)}`,
        5,
        5
      );
      if (liveMsgs.length > 0) {
        ingestBeds24MessageBatch(db, liveMsgs, {
          nowIso: new Date().toISOString(),
          b24BookingToLocalId: new Map([[bookingId, input.reservationId]]),
          allowClearRnrOnRecentOnly: false,
        });
      }
    } catch (err) {
      throw new Error(
        `Could not verify delivery with live Beds24 (${err instanceof Error ? err.message : 'network error'}). Keep lock or verify in Beds24 before using Reset Lock.`
      );
    }
  }

  const candidates = db
    .prepare(
      `SELECT beds24_message_id, sent_at FROM messages
       WHERE reservation_id = ? AND direction = 'host' AND trim(body_original) = trim(?)
       ORDER BY sent_at DESC, id DESC LIMIT 10`
    )
    .all(input.reservationId, input.expectedBody) as Array<{ beds24_message_id: string | null; sent_at: string }>;

  const sinceMs = input.sinceIso ? parseBeds24TimestampMs(input.sinceIso) : NaN;
  const cutoffMs = Number.isFinite(sinceMs) ? sinceMs - 5 * 60_000 : null;

  const match = candidates.find((row) => {
    if (cutoffMs === null) return true;
    const msgMs = parseBeds24TimestampMs(row.sent_at);
    return !Number.isFinite(msgMs) || msgMs >= cutoffMs;
  });

  if (match) {
    return {
      confirmedDelivered: true,
      beds24MessageId: match.beds24_message_id,
      detail: checkedLive
        ? 'Confirmed delivered in live Beds24 message thread.'
        : 'Found matching delivered host message in thread history.',
    };
  }
  return {
    confirmedDelivered: false,
    beds24MessageId: null,
    detail: checkedLive
      ? 'Checked live Beds24 thread — message was not delivered.'
      : 'Read-only check found no delivered copy.',
  };
}

export function computeBackfillMaxAgeDays(oldestReceivedIso: string | null | undefined, nowMs = Date.now()): number {
  if (!oldestReceivedIso) return 180;
  const parsed = Date.parse(oldestReceivedIso);
  if (!Number.isFinite(parsed)) return 180;
  const days = Math.ceil((nowMs - parsed) / 86_400_000) + 7;
  return Math.max(30, Math.min(999, days));
}

/**
 * Read-only real Beds24 v2 sync: pulls Properties/Rooms, Active/Upcoming/Recent Bookings,
 * and Guest/Host Messages into local SQLite. Zero writes to Beds24.
 */
export async function runIncrementalSync(db: DatabaseSync): Promise<Beds24SyncSummary> {
  const now = new Date().toISOString();

  if (!isBeds24Configured()) {
    const counts = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM properties WHERE active = 1) AS prop_count,
           (SELECT COUNT(*) FROM reservations WHERE status IN ('confirmed', 'enquiry')) AS res_count,
           (SELECT COUNT(*) FROM messages) AS msg_count`
      )
      .get() as { prop_count: number; res_count: number; msg_count: number };

    return {
      mode: 'SHADOW_SAFE',
      propertiesSynced: counts.prop_count,
      bookingsChecked: counts.res_count,
      messagesChecked: counts.msg_count,
      updated: 0,
      detail: 'Add BEDS24_REFRESH_TOKEN to .env.local to pull live read-only Beds24 data.',
    };
  }

  // 1. Ensure canonical 14 short unit names & regions (Shirakaba = Otaru)
  const propMap = consolidateCanonicalProperties(db);
  const b24PropIds = new Set<string>(
    (db.prepare('SELECT DISTINCT beds24_property_id FROM properties WHERE beds24_property_id IS NOT NULL').all() as Array<{
      beds24_property_id: string;
    }>).map((r) => r.beds24_property_id)
  );
  const propertiesSynced = b24PropIds.size;

  // Remove sample DEMO-* rows once real Beds24 properties exist
  if (propertiesSynced > 0) {
    db.prepare(`DELETE FROM reservations WHERE beds24_ref LIKE 'DEMO-%'`).run();
  }

  // Snapshot existing beds24_refs before upsert so newly discovered older bookings get full message history
  const preExistingRefs = new Set<string>(
    (db.prepare('SELECT beds24_ref FROM reservations').all() as Array<{ beds24_ref: string }>).map((r) => r.beds24_ref)
  );

  // 2. Delta-only bookings sync: pull ONLY bookings created/modified since last sync (10-min safety overlap).
  // Falls back to full departureFrom=-7d only on first-ever sync or once every 24h for reconciliation.
  const readSettingIso = (key: string): string | null => {
    try {
      const row = db.prepare(`SELECT value_json FROM settings WHERE key = ?`).get(key) as
        | { value_json: string }
        | undefined;
      if (!row?.value_json) return null;
      const parsed = JSON.parse(row.value_json);
      return typeof parsed === 'string' && parsed ? parsed : null;
    } catch {
      return null;
    }
  };
  const writeSettingIso = (key: string, iso: string) => {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(key, JSON.stringify(iso), iso);
  };

  const lastBookingsSyncIso = readSettingIso('last_bookings_sync_at');
  const lastFullBookingsSyncIso = readSettingIso('last_full_bookings_sync_at');
  const nowMs = Date.now();
  const needsFullBookingsRecon =
    preExistingRefs.size === 0 ||
    !lastBookingsSyncIso ||
    !lastFullBookingsSyncIso ||
    nowMs - Date.parse(lastFullBookingsSyncIso) >= 24 * 3_600_000;

  let bookingsUrl: string;
  let cancelledUrl: string;
  if (needsFullBookingsRecon) {
    const fromDate = new Date(nowMs - 7 * 86400_000).toISOString().slice(0, 10);
    bookingsUrl = `${BEDS24_BASE_URL}/bookings?departureFrom=${fromDate}&includeInvoiceItems=true`;
    cancelledUrl = `${BEDS24_BASE_URL}/bookings?departureFrom=${fromDate}&status=cancelled`;
  } else {
    const overlapMs = Math.max(0, Date.parse(lastBookingsSyncIso) - 10 * 60_000);
    const modifiedFrom = new Date(overlapMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    bookingsUrl = `${BEDS24_BASE_URL}/bookings?modifiedFrom=${encodeURIComponent(modifiedFrom)}&includeInvoiceItems=true`;
    cancelledUrl = `${BEDS24_BASE_URL}/bookings?modifiedFrom=${encodeURIComponent(modifiedFrom)}&status=cancelled`;
  }

  const [activeBookings, cancelledBookings] = await Promise.all([
    beds24GetAllPages(bookingsUrl, needsFullBookingsRecon ? 25 : 8, 35),
    beds24GetAllPages(cancelledUrl, needsFullBookingsRecon ? 10 : 5, 35),
  ]);
  // Merge by booking id (active bookings first, then cancelled ones that already exist or are in window)
  const seenBookingIds = new Set<string>(activeBookings.map((b) => String(b.id || '').trim()).filter(Boolean));
  const rawBookings = [
    ...activeBookings,
    ...cancelledBookings.filter((b) => {
      const id = String(b.id || '').trim();
      return Boolean(id) && !seenBookingIds.has(id);
    }),
  ];

  const defaultRnrPropIds = getDefaultRnrPropertyIds(db);

  const upsertBooking = db.prepare(
    `INSERT INTO reservations (
       beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
       guest_first, guest_last, guest_lang, lang_source, adults, children, act_ttl, phone, email, country,
       subtotal, cleaning_fee, commission, payout, clean_status, reply_not_required, received_at, cancelled_at, modified_at, synced_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(beds24_ref) DO UPDATE SET
       reservation_no = excluded.reservation_no,
       property_id = excluded.property_id,
       status = CASE WHEN reservations.clean_status IN ('Done', 'Skip') AND reservations.status = 'archived' THEN 'archived' ELSE excluded.status END,
       ota = excluded.ota,
       checkin = excluded.checkin,
       checkout = excluded.checkout,
       nights = excluded.nights,
       adults = excluded.adults,
       children = excluded.children,
       act_ttl = COALESCE(reservations.act_ttl, excluded.act_ttl),
       guest_lang = CASE WHEN reservations.lang_source = 'manual' THEN reservations.guest_lang ELSE excluded.guest_lang END,
       lang_source = CASE WHEN reservations.lang_source = 'manual' THEN 'manual' ELSE excluded.lang_source END,
       phone = COALESCE(NULLIF(reservations.phone, ''), excluded.phone),
       email = COALESCE(NULLIF(reservations.email, ''), excluded.email),
       country = COALESCE(excluded.country, reservations.country),
       subtotal = CASE
         WHEN excluded.subtotal IS NOT NULL AND (excluded.subtotal > 0 OR COALESCE(reservations.subtotal, 0) = 0)
           THEN excluded.subtotal
         ELSE reservations.subtotal
       END,
       cleaning_fee = CASE
         WHEN excluded.cleaning_fee IS NOT NULL AND (excluded.cleaning_fee > 0 OR COALESCE(reservations.cleaning_fee, 0) = 0)
           THEN excluded.cleaning_fee
         ELSE reservations.cleaning_fee
       END,
       commission = CASE
         WHEN excluded.commission IS NOT NULL AND (excluded.commission > 0 OR COALESCE(reservations.commission, 0) = 0)
           THEN excluded.commission
         ELSE reservations.commission
       END,
       payout = CASE
         WHEN excluded.payout IS NULL THEN reservations.payout
         WHEN (COALESCE(excluded.commission, 0) = 0 AND COALESCE(reservations.commission, 0) > 0)
           OR (COALESCE(excluded.cleaning_fee, 0) = 0 AND COALESCE(reservations.cleaning_fee, 0) > 0)
           THEN COALESCE(reservations.payout, excluded.payout)
         WHEN excluded.payout > 0 OR COALESCE(reservations.payout, 0) = 0
           THEN excluded.payout
         ELSE reservations.payout
       END,
       mgmt_fee = CASE
         WHEN (
           excluded.payout IS NOT NULL
           AND excluded.payout > 0
           AND excluded.payout != COALESCE(reservations.payout, -1)
           AND NOT (
             (COALESCE(excluded.commission, 0) = 0 AND COALESCE(reservations.commission, 0) > 0)
             OR (COALESCE(excluded.cleaning_fee, 0) = 0 AND COALESCE(reservations.cleaning_fee, 0) > 0)
           )
         ) OR (
           excluded.cleaning_fee IS NOT NULL
           AND excluded.cleaning_fee > 0
           AND excluded.cleaning_fee != COALESCE(reservations.cleaning_fee, -1)
         )
           THEN NULL
         ELSE reservations.mgmt_fee
       END,
       margin = CASE
         WHEN (
           excluded.payout IS NOT NULL
           AND excluded.payout > 0
           AND excluded.payout != COALESCE(reservations.payout, -1)
           AND NOT (
             (COALESCE(excluded.commission, 0) = 0 AND COALESCE(reservations.commission, 0) > 0)
             OR (COALESCE(excluded.cleaning_fee, 0) = 0 AND COALESCE(reservations.cleaning_fee, 0) > 0)
           )
         ) OR (
           excluded.cleaning_fee IS NOT NULL
           AND excluded.cleaning_fee > 0
           AND excluded.cleaning_fee != COALESCE(reservations.cleaning_fee, -1)
         )
           THEN NULL
         ELSE reservations.margin
       END,
       received_at = COALESCE(reservations.received_at, excluded.received_at),
       cancelled_at = COALESCE(excluded.cancelled_at, reservations.cancelled_at),
       modified_at = excluded.modified_at,
       synced_at = excluded.synced_at`
  );
  const insertStage = db.prepare(
    `INSERT OR IGNORE INTO reservation_stages (reservation_id, stage_key, state) VALUES (?, ?, 'N_Send')`
  );
  const getPropInfo = db.prepare('SELECT code, name_en, region FROM properties WHERE id = ?');
  const getPrevBooking = db.prepare('SELECT id, status, checkin, checkout FROM reservations WHERE beds24_ref = ?');
  const getLocalId = db.prepare('SELECT id FROM reservations WHERE beds24_ref = ?');
  const deleteCancelledDrafts = db.prepare(`DELETE FROM drafts WHERE reservation_id = ? AND state = 'draft'`);

  const b24BookingToLocalId = new Map<string, number>();
  const newlySeenOlderBookingRefs: string[] = [];
  const olderCutoffMs = Date.now() - 25 * 86_400_000;
  let updated = 0;

  db.exec('BEGIN');
  try {
    for (const b of rawBookings) {
      const b24Ref = String(b.id || '').trim();
      const rawStatus = String(b.status || '').toLowerCase();
      if (!b24Ref || rawStatus === 'black') continue;

      const pId = String(b.propertyId || '').trim();
      const rId = String(b.roomId || '').trim();
      const localPropId = propMap.get(`${pId}:${rId}`) ?? propMap.get(`${pId}:`);
      if (!localPropId) continue;

      const checkin = String(b.arrival || '').slice(0, 10);
      const checkout = String(b.departure || '').slice(0, 10);
      if (!checkin || !checkout) continue;

      const status =
        rawStatus === 'cancelled'
          ? 'cancelled'
          : rawStatus === 'inquiry' || rawStatus === 'request'
            ? 'enquiry'
            : 'confirmed';

      const nights = Math.max(1, Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86400_000) || 1);
      const adults = Number(b.numAdult || 1);
      const children = Number(b.numChild || 0);
      const phone = b.phone ? String(b.phone) : b.mobile ? String(b.mobile) : null;
      const country = b.country2 ? String(b.country2) : b.country ? String(b.country) : null;
      const resolvedLang = resolveGuestLanguage({
        otaLanguage: b.lang ? String(b.lang) : null,
        country,
        phone,
      });
      const fin = parseBeds24Financials(b);

      const propInfo = getPropInfo.get(localPropId) as
        | { code: string; name_en: string; region: string }
        | undefined;
      const defaultClean = propInfo?.region === 'Sapporo' ? 'Skip' : 'N_Send';
      const defaultRnr = defaultRnrPropIds.has(localPropId) ? 1 : 0;
      const prevBooking = getPrevBooking.get(b24Ref) as
        | { id: number; status: string; checkin: string; checkout: string }
        | undefined;

      const otaCode = mapOtaCode(b.channel, b.apiSource);
      const otaRefNo = String(b.apiReference || b24Ref);
      const guestFirst = String(b.firstName || 'Guest').trim();
      const guestLast = String(b.lastName || '').trim();
      const guestName = `${guestFirst} ${guestLast}`.trim() || 'Guest';

      const bookingTimeStr = b.bookingTime ? String(b.bookingTime) : null;
      const cancelTimeStr = b.cancelTime
        ? String(b.cancelTime)
        : status === 'cancelled'
          ? String(b.modifiedTime || now)
          : null;
      upsertBooking.run(
        b24Ref,
        otaRefNo,
        localPropId,
        status,
        otaCode,
        checkin,
        checkout,
        nights,
        guestFirst,
        guestLast,
        resolvedLang.lang,
        resolvedLang.source,
        adults,
        children,
        adults + children,
        phone,
        b.email ? String(b.email) : null,
        country,
        fin.subtotal,
        fin.cleaning,
        fin.commission,
        fin.payout,
        defaultClean,
        defaultRnr,
        bookingTimeStr,
        cancelTimeStr,
        String(b.modifiedTime || now),
        now
      );

      const localRow = getLocalId.get(b24Ref) as { id: number };
      b24BookingToLocalId.set(b24Ref, localRow.id);

      // Emit Home tab feed notifications for new bookings, cancellations, and Tokinoma/Otaru cleaning changes
      const isNewConfirmed = !prevBooking && status === 'confirmed';
      const isNewlyCancelled = Boolean(prevBooking && prevBooking.status !== 'cancelled' && status === 'cancelled');
      const datesChanged = Boolean(
        prevBooking &&
          (prevBooking.checkin !== checkin || prevBooking.checkout !== checkout || prevBooking.status !== status)
      );
      if (isNewConfirmed) {
        recordHomeFeedEvent(db, {
          eventType: 'new_reservation',
          dedupKey: `new_res:${localRow.id}`,
          propertyId: localPropId,
          reservationId: localRow.id,
          payload: {
            ota: otaCode,
            otaNo: otaRefNo,
            propertyCode: propInfo?.code,
            propertyName: propInfo?.name_en,
            guestName,
            checkin,
            checkout,
            nights,
            guests: Math.max(1, adults + children),
          },
          eventAt: bookingTimeStr || now,
        });
      }
      if (isNewlyCancelled) {
        recordHomeFeedEvent(db, {
          eventType: 'cancelled_reservation',
          dedupKey: `cancel_res:${localRow.id}`,
          propertyId: localPropId,
          reservationId: localRow.id,
          payload: {
            ota: otaCode,
            otaNo: otaRefNo,
            propertyCode: propInfo?.code,
            propertyName: propInfo?.name_en,
            guestName,
            checkin,
            checkout,
            nights,
            guests: Math.max(1, adults + children),
          },
          eventAt: cancelTimeStr || now,
        });
      }
      const cleanGroup = propInfo ? isCleaningTrackedProperty(propInfo.code) : null;
      if (cleanGroup && (isNewConfirmed || isNewlyCancelled || (datesChanged && (status === 'confirmed' || prevBooking?.status === 'confirmed')))) {
        const targetYm = checkout.slice(0, 7);
        const mNum = parseInt(targetYm.slice(5, 7), 10);
        recordHomeFeedEvent(db, {
          eventType: 'cleaning_updated',
          dedupKey: `clean_upd:${localRow.id}:${status}:${checkin}:${checkout}`,
          propertyId: localPropId,
          reservationId: localRow.id,
          targetMonth: targetYm,
          payload: {
            propertyCode: propInfo?.code,
            propertyName: propInfo?.name_en,
            cleaningGroup: cleanGroup,
            cleaningMonthLabel: cleanGroup === 'tokinoma' ? `Tokinoma 清掃 (${mNum}月)` : `小樽 ${mNum}月`,
            cleaningSummary: `${isNewlyCancelled ? 'Cancelled' : isNewConfirmed ? 'New booking' : 'Dates updated'} · ${propInfo?.name_en} (${checkin.slice(5)}~${checkout.slice(5)})`,
          },
          eventAt: now,
        });
      }
      if (status === 'cancelled') {
        deleteCancelledDrafts.run(localRow.id);
      } else if (!preExistingRefs.has(b24Ref) && bookingTimeStr && Date.parse(bookingTimeStr) < olderCutoffMs) {
        newlySeenOlderBookingRefs.push(b24Ref);
      }
      for (const stage of STAGE_KEYS) {
        insertStage.run(localRow.id, stage);
      }
      updated++;
    }
    // Advance sync watermarks atomically inside the booking transaction so a rollback never skips missed bookings
    writeSettingIso('last_bookings_sync_at', now);
    if (needsFullBookingsRecon) {
      writeSettingIso('last_full_bookings_sync_at', now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // 3. Pull real messages per property (read-only; auto-backfill full history once if never backfilled)
  const backfillRow = db.prepare(`SELECT value_json FROM settings WHERE key = 'messages_backfill_done_at'`).get() as
    | { value_json: string }
    | undefined;
  const needsFullBackfill = !backfillRow?.value_json;
  // Delta-only messages: after initial backfill, only pull the last 1 day of messages (instead of 30 days)
  let messageMaxAge = 1;
  let messageMaxPages = 4;
  if (needsFullBackfill) {
    const oldestRow = db
      .prepare(
        `SELECT MIN(received_at) AS oldest_rec FROM reservations
         WHERE status IN ('confirmed', 'enquiry') AND checkout >= date('now', '-7 days') AND received_at IS NOT NULL`
      )
      .get() as { oldest_rec: string | null } | undefined;
    messageMaxAge = computeBackfillMaxAgeDays(oldestRow?.oldest_rec);
    messageMaxPages = 40;
  }

  let messagesChecked = 0;
  let messagesInserted = 0;

  try {
    for (const pId of b24PropIds) {
      const msgs = await beds24GetAllPages(
        `${BEDS24_BASE_URL}/bookings/messages?propertyId=${encodeURIComponent(pId)}&maxAge=${messageMaxAge}`,
        messageMaxPages
      );
      const batch = ingestBeds24MessageBatch(db, msgs, {
        nowIso: now,
        b24BookingToLocalId,
        allowClearRnrOnRecentOnly: needsFullBackfill,
        defaultRnrPropertyIds: defaultRnrPropIds,
      });
      messagesChecked += batch.checked;
      messagesInserted += batch.inserted;
    }

    if (needsFullBackfill) {
      db.prepare(
        `INSERT INTO settings (key, value_json, description, updated_by, updated_at)
         VALUES ('messages_backfill_done_at', ?, 'Timestamp of last full historical Beds24 message backfill', 'system', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      ).run(JSON.stringify(now), now);
    } else if (newlySeenOlderBookingRefs.length > 0) {
      // Pull complete message thread for any newly seen booking made >25 days ago
      for (const ref of newlySeenOlderBookingRefs.slice(0, 20)) {
        const msgs = await beds24GetAllPages(
          `${BEDS24_BASE_URL}/bookings/messages?bookingId=${encodeURIComponent(ref)}`,
          10
        );
        const batch = ingestBeds24MessageBatch(db, msgs, {
          nowIso: now,
          b24BookingToLocalId,
          allowClearRnrOnRecentOnly: true,
          defaultRnrPropertyIds: defaultRnrPropIds,
        });
        messagesChecked += batch.checked;
        messagesInserted += batch.inserted;
      }
    }
  } catch (err) {
    // Even if message sync aborts mid-way (e.g. low Beds24 credits or timeout), notify open UI tabs
    // of already-committed bookings/messages so nothing sits stale until the next poll.
    if (updated > 0 || messagesInserted > 0) {
      emitAppEvent({ type: 'sync_completed' });
      scheduleInstantMirrorUpdate(db);
    }
    if (updated > 0) {
      void maybeSyncPier6ResLookup(db, { force: true });
    }
    throw err;
  }

  // Full backfill reconciliation pass for any pre-existing threads
  if (needsFullBackfill) {
    const rnrIdList = Array.from(defaultRnrPropIds);
    if (rnrIdList.length > 0) {
      const ph = rnrIdList.map(() => '?').join(',');
      db.prepare(
        `UPDATE reservations
         SET retired_at = NULL,
             reply_not_required = CASE WHEN property_id IN (${ph}) THEN 1 ELSE 0 END
         WHERE status = 'enquiry' AND retired_at IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM messages m
             WHERE m.reservation_id = reservations.id AND m.direction = 'guest' AND m.sent_at > reservations.retired_at
           )`
      ).run(...rnrIdList);
    } else {
      db.exec(`
        UPDATE reservations
        SET retired_at = NULL, reply_not_required = 0
        WHERE status = 'enquiry' AND retired_at IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM messages m
            WHERE m.reservation_id = reservations.id AND m.direction = 'guest' AND m.sent_at > reservations.retired_at
          );
      `);
    }
    db.exec(`
      UPDATE reservations
      SET needs_reply = CASE
        WHEN reply_not_required = 1 THEN 0
        WHEN (
          SELECT direction FROM messages m
          WHERE m.reservation_id = reservations.id
          ORDER BY m.sent_at DESC, m.id DESC LIMIT 1
        ) = 'guest' THEN 1
        ELSE 0
      END
      WHERE status IN ('confirmed', 'enquiry');
    `);
  }

  retireStaleEnquiries(db);
  autoArchiveCompletedReservations(db);
  // Proactively backfill derived act_clean / mgmt_fee / margin from property_economics on every sync
  // Exact V1.3.4 rule: mgmt_fee = (payout - guest cleaning_fee) * mgmt_fee_pct
  db.exec(`
    UPDATE reservations
    SET
      act_clean = COALESCE(act_clean, (SELECT clean_cost FROM property_economics e WHERE e.property_id = reservations.property_id), 0),
      mgmt_fee = COALESCE(
        mgmt_fee,
        ROUND(MAX(0, payout - COALESCE(cleaning_fee, 0)) * COALESCE((SELECT mgmt_fee_pct FROM property_economics e WHERE e.property_id = reservations.property_id), 0) / 100.0)
      ),
      margin = COALESCE(
        margin,
        ROUND(
          payout
          - COALESCE(act_clean, (SELECT clean_cost FROM property_economics e WHERE e.property_id = reservations.property_id), 0)
          - COALESCE(
              mgmt_fee,
              ROUND(MAX(0, payout - COALESCE(cleaning_fee, 0)) * COALESCE((SELECT mgmt_fee_pct FROM property_economics e WHERE e.property_id = reservations.property_id), 0) / 100.0)
            )
        )
      )
    WHERE status IN ('confirmed', 'archived')
      AND payout IS NOT NULL AND payout > 0
      AND (act_clean IS NULL OR mgmt_fee IS NULL OR margin IS NULL);
  `);
  // 4. Sync 365-day Beds24 calendar prices ONLY once every 24h (never on every 10-min delta sync;
  // Push B24 already updates edited dates immediately in real time).
  let pricesUpdated = 0;
  const lastPricesSyncIso = readSettingIso('last_daily_prices_sync_at');
  const needsDailyPriceSync =
    !lastPricesSyncIso || nowMs - Date.parse(lastPricesSyncIso) >= 24 * 3_600_000;
  if (needsDailyPriceSync) {
    try {
      pricesUpdated = await syncBeds24DailyPrices(db);
      if (pricesUpdated > 0) {
        writeSettingIso('last_daily_prices_sync_at', now);
      }
    } catch (priceErr) {
      console.warn('Beds24 daily price sync skipped:', priceErr instanceof Error ? priceErr.message : priceErr);
    }
  }

  refreshAllPipelineHealth(db);

  if (updated > 0 || messagesChecked > 0 || pricesUpdated > 0) {
    emitAppEvent({ type: 'sync_completed' });
    scheduleInstantMirrorUpdate(db);
  }
  if (updated > 0) {
    void maybeSyncPier6ResLookup(db, { force: true });
  }

  return {
    mode: 'LIVE',
    propertiesSynced,
    bookingsChecked: rawBookings.length,
    messagesChecked,
    updated,
    detail: `Synced ${propertiesSynced} units, ${updated} active bookings, ${messagesChecked} messages, ${pricesUpdated} daily rates (read-only).`,
  };
}

/**
 * Fetches live 365-day room prices from Beds24 v2 `/inventory/rooms/calendar`
 * and updates `daily_rates.b24_price` + `b24_fetched_at`.
 */
export async function syncBeds24DailyPrices(db: DatabaseSync): Promise<number> {
  if (!isBeds24Configured()) return 0;

  const props = db
    .prepare(
      `SELECT id, beds24_room_id FROM properties
       WHERE active = 1 AND beds24_room_id IS NOT NULL AND TRIM(beds24_room_id) != ''`
    )
    .all() as Array<{ id: number; beds24_room_id: string }>;
  if (props.length === 0) return 0;

  const jstNow = new Date(Date.now() + 9 * 3600_000);
  const startDate = new Date(Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate() + 1))
    .toISOString()
    .slice(0, 10);
  const endDate = new Date(Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate() + 365))
    .toISOString()
    .slice(0, 10);
  const fetchedAt = new Date().toISOString();

  const upsertRate = db.prepare(
    `INSERT INTO daily_rates (property_id, stay_date, b24_price, b24_fetched_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(property_id, stay_date) DO UPDATE SET
       b24_price = excluded.b24_price,
       b24_fetched_at = excluded.b24_fetched_at`
  );

  let totalUpserted = 0;
  for (const prop of props) {
    const roomId = String(prop.beds24_room_id).trim();
    const url = `${BEDS24_BASE_URL}/inventory/rooms/calendar?roomId=${encodeURIComponent(roomId)}&startDate=${startDate}&endDate=${endDate}&includePrices=true`;
    const rows = await beds24GetAllPages(url, 5);
    if (rows.length === 0) continue;

    db.exec('BEGIN');
    try {
      for (const item of rows) {
        const cal = Array.isArray(item.calendar) ? (item.calendar as Array<Record<string, unknown>>) : [];
        for (const seg of cal) {
          const from = String(seg.from || '').slice(0, 10);
          const to = String(seg.to || from).slice(0, 10);
          const priceRaw = seg.price1 ?? seg.price;
          const price = priceRaw !== null && priceRaw !== undefined && priceRaw !== '' ? Math.round(Number(priceRaw)) : null;
          if (!from || price === null || !Number.isFinite(price) || price <= 0) continue;

          const startMs = Date.parse(`${from}T00:00:00Z`);
          const endMs = Date.parse(`${to}T00:00:00Z`);
          if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;

          for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
            const iso = new Date(ms).toISOString().slice(0, 10);
            if (iso < startDate || iso > endDate) continue;
            upsertRate.run(prop.id, iso, price, fetchedAt);
            totalUpserted++;
          }
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return totalUpserted;
}

/**
 * Pushes edited daily room prices to Beds24 v2 `POST /inventory/rooms/calendar`.
 * Only called when `settings.pricing_write_on` is enabled.
 */
export async function pushBeds24DailyPrices(
  db: DatabaseSync,
  edits: Array<{ propertyId: number; date: string; priceJpy: number }>
): Promise<{ roomsPushed: number; datesPushed: number }> {
  if (!isBeds24Configured()) {
    throw new Error('Beds24 API token (BEDS24_REFRESH_TOKEN) is not configured on this server.');
  }

  const byRoom = new Map<number, Array<{ from: string; to: string; price1: number }>>();
  const getRoom = db.prepare(`SELECT beds24_room_id, name_en FROM properties WHERE id = ?`);

  for (const e of edits) {
    const row = getRoom.get(e.propertyId) as { beds24_room_id: string | null; name_en: string } | undefined;
    const roomId = row?.beds24_room_id ? Number(row.beds24_room_id) : NaN;
    if (!Number.isFinite(roomId) || roomId <= 0) {
      throw new Error(`Property ${row?.name_en || e.propertyId} is missing beds24_room_id.`);
    }
    if (!byRoom.has(roomId)) byRoom.set(roomId, []);
    byRoom.get(roomId)!.push({ from: e.date, to: e.date, price1: Math.round(e.priceJpy) });
  }

  const payload = Array.from(byRoom.entries()).map(([roomId, calendar]) => ({ roomId, calendar }));

  let token = await getBeds24PriceAccessToken(false);
  let res = await fetch(`${BEDS24_BASE_URL}/inventory/rooms/calendar`, {
    method: 'POST',
    headers: {
      token,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  });

  if (res.status === 401) {
    token = await getBeds24PriceAccessToken(true);
    res = await fetch(`${BEDS24_BASE_URL}/inventory/rooms/calendar`, {
      method: 'POST',
      headers: {
        token,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25_000),
    });
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Beds24 rate push failed (HTTP ${res.status}): ${detail.slice(0, 180)}`);
  }

  const json = (await res.json().catch(() => null)) as Array<{ success?: boolean; errors?: unknown[] }> | null;
  if (Array.isArray(json)) {
    const failed = json.find((item) => item && item.success === false);
    if (failed) {
      throw new Error(`Beds24 rejected rate update: ${JSON.stringify(failed.errors || failed).slice(0, 180)}`);
    }
  }

  return { roomsPushed: byRoom.size, datesPushed: edits.length };
}

export interface Beds24CalendarEntry {
  from: string;
  to: string;
  numAvail?: number;
  price1?: number;
}

/**
 * Pushes per-room calendar inventory (`numAvail`) and/or daily price (`price1`) ranges
 * to Beds24 v2 `POST /inventory/rooms/calendar`.
 */
export async function pushBeds24RoomCalendarEntries(
  roomId: number,
  calendar: Beds24CalendarEntry[]
): Promise<void> {
  if (!isBeds24Configured()) {
    throw new Error('Beds24 API token (BEDS24_REFRESH_TOKEN) is not configured on this server.');
  }
  if (!Number.isFinite(roomId) || roomId <= 0) {
    throw new Error(`Invalid Beds24 roomId: ${roomId}`);
  }
  if (calendar.length === 0) return;

  const payload = [{ roomId, calendar }];

  let token = await getBeds24PriceAccessToken(false);
  let res = await fetch(`${BEDS24_BASE_URL}/inventory/rooms/calendar`, {
    method: 'POST',
    headers: {
      token,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  });

  if (res.status === 401) {
    token = await getBeds24PriceAccessToken(true);
    res = await fetch(`${BEDS24_BASE_URL}/inventory/rooms/calendar`, {
      method: 'POST',
      headers: {
        token,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25_000),
    });
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Beds24 calendar update failed (HTTP ${res.status}): ${detail.slice(0, 180)}`);
  }

  const json = (await res.json().catch(() => null)) as Array<{ success?: boolean; errors?: unknown[] }> | null;
  if (Array.isArray(json)) {
    const failed = json.find((item) => item && item.success === false);
    if (failed) {
      throw new Error(`Beds24 rejected calendar update: ${JSON.stringify(failed.errors || failed).slice(0, 180)}`);
    }
  }
}

/**
 * Fetches live non-cancelled booking nights for a single Beds24 room within `[startDate, endDate]`.
 * Used before opening newly rolled-in dates (`numAvail: 1`) so an existing booking is never overbooked.
 */
export async function fetchBeds24ActiveBookingDatesForRoom(
  roomId: number,
  startDate: string,
  endDate: string
): Promise<Set<string>> {
  const occupied = new Set<string>();
  if (!isBeds24Configured() || !Number.isFinite(roomId) || roomId <= 0) return occupied;

  const url = `${BEDS24_BASE_URL}/bookings?roomId=${encodeURIComponent(String(roomId))}&arrivalTo=${encodeURIComponent(endDate)}&departureFrom=${encodeURIComponent(startDate)}`;
  const rows = await beds24GetAllPages(url, 10, 20);

  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return occupied;

  for (const raw of rows) {
    const status = String(raw.status || '').toLowerCase();
    if (status === 'cancelled' || status === 'canceled' || status === 'inquiry') continue;
    const arr = String(raw.arrival || '').slice(0, 10);
    const dep = String(raw.departure || '').slice(0, 10);
    const arrMs = Date.parse(`${arr}T00:00:00Z`);
    const depMs = Date.parse(`${dep}T00:00:00Z`);
    if (!Number.isFinite(arrMs) || !Number.isFinite(depMs)) continue;
    const fromMs = Math.max(arrMs, startMs);
    const toMs = Math.min(depMs - 86_400_000, endMs);
    for (let ms = fromMs; ms <= toMs; ms += 86_400_000) {
      occupied.add(new Date(ms).toISOString().slice(0, 10));
    }
  }
  return occupied;
}

/**
 * Fetches live room prices from Beds24 for a targeted list of (propertyId, date) cells.
 * Used after `pushBeds24DailyPrices` to verify actual Beds24 prices before updating the Beds24 row.
 */
export async function fetchBeds24PricesForEdits(
  db: DatabaseSync,
  edits: Array<{ propertyId: number; date: string }>
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (!isBeds24Configured() || edits.length === 0) return result;

  const byProp = new Map<number, { minDate: string; maxDate: string }>();
  for (const e of edits) {
    const cur = byProp.get(e.propertyId);
    if (!cur) {
      byProp.set(e.propertyId, { minDate: e.date, maxDate: e.date });
    } else {
      if (e.date < cur.minDate) cur.minDate = e.date;
      if (e.date > cur.maxDate) cur.maxDate = e.date;
    }
  }

  const getRoom = db.prepare(`SELECT beds24_room_id FROM properties WHERE id = ?`);

  for (const [propertyId, range] of byProp.entries()) {
    const row = getRoom.get(propertyId) as { beds24_room_id: string | null } | undefined;
    const roomId = row?.beds24_room_id?.trim();
    if (!roomId) continue;

    const url = `${BEDS24_BASE_URL}/inventory/rooms/calendar?roomId=${encodeURIComponent(roomId)}&startDate=${range.minDate}&endDate=${range.maxDate}&includePrices=true`;
    // Manual Push B24 read-back has priority over background syncs (allow down to 5 credits)
    const rows = await beds24GetAllPages(url, 3, 5);
    for (const item of rows) {
      const cal = Array.isArray(item.calendar) ? (item.calendar as Array<Record<string, unknown>>) : [];
      for (const seg of cal) {
        const from = String(seg.from || '').slice(0, 10);
        const to = String(seg.to || from).slice(0, 10);
        const priceRaw = seg.price1 ?? seg.price;
        const price = priceRaw !== null && priceRaw !== undefined && priceRaw !== '' ? Math.round(Number(priceRaw)) : null;
        if (!from || price === null || !Number.isFinite(price) || price <= 0) continue;

        const startMs = Date.parse(`${from}T00:00:00Z`);
        const endMs = Date.parse(`${to}T00:00:00Z`);
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;

        for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
          const iso = new Date(ms).toISOString().slice(0, 10);
          if (iso < range.minDate || iso > range.maxDate) continue;
          result.set(`${propertyId}|${iso}`, price);
        }
      }
    }
  }

  return result;
}

function parseBeds24TimestampMs(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return NaN;
  if (trimmed.includes('T')) {
    return Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed) ? trimmed : `${trimmed}Z`);
  }
  return Date.parse(`${trimmed.replace(' ', 'T')}Z`);
}

/**
 * Inserts a batch of Beds24 messages and atomically updates `reply_not_required`,
 * `retired_at`, and `needs_reply` for every touched reservation in the same transaction.
 * Guarantees a partial multi-property sync failure can never leave unread guest messages buried.
 */
export function ingestBeds24MessageBatch(
  db: DatabaseSync,
  msgs: Array<Record<string, unknown>>,
  opts: {
    nowIso: string;
    b24BookingToLocalId?: Map<string, number>;
    allowClearRnrOnRecentOnly: boolean;
    defaultRnrPropertyIds?: Set<number>;
  }
): { checked: number; inserted: number } {
  const recentCutoffMs = Date.now() - 30 * 86_400_000;
  const defaultRnrPropIds = opts.defaultRnrPropertyIds ?? getDefaultRnrPropertyIds(db);
  const upsertMsg = db.prepare(
    `INSERT OR IGNORE INTO messages (beds24_message_id, reservation_id, direction, source, sent_at, body_original)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const findRes = db.prepare('SELECT id FROM reservations WHERE beds24_ref = ?');
  const getResPropId = db.prepare('SELECT property_id FROM reservations WHERE id = ?');
  const clearRnr = db.prepare(`UPDATE reservations SET reply_not_required = 0, retired_at = NULL WHERE id = ?`);
  const keepRnrActive = db.prepare(`UPDATE reservations SET reply_not_required = 1, retired_at = NULL WHERE id = ?`);
  const restoreEnquiry = db.prepare(
    `UPDATE reservations
     SET retired_at = NULL, reply_not_required = 0
     WHERE id = ? AND status = 'enquiry' AND retired_at IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM messages m
         WHERE m.reservation_id = reservations.id AND m.direction = 'guest' AND m.sent_at > reservations.retired_at
       )`
  );
  const restoreEnquiryKeepRnr = db.prepare(
    `UPDATE reservations
     SET retired_at = NULL, reply_not_required = 1
     WHERE id = ? AND status = 'enquiry' AND retired_at IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM messages m
         WHERE m.reservation_id = reservations.id AND m.direction = 'guest' AND m.sent_at > reservations.retired_at
       )`
  );
  const recomputeNeedsReply = db.prepare(
    `UPDATE reservations
     SET needs_reply = CASE
       WHEN reply_not_required = 1 THEN 0
       WHEN (
         SELECT direction FROM messages m
         WHERE m.reservation_id = reservations.id
         ORDER BY m.sent_at DESC, m.id DESC LIMIT 1
       ) = 'guest' THEN 1
       ELSE 0
     END
     WHERE id = ? AND status IN ('confirmed', 'enquiry')`
  );

  let checked = 0;
  let inserted = 0;
  const newGuestMsgResIds = new Set<number>();
  const touchedResIds = new Set<number>();

  db.exec('BEGIN');
  try {
    for (const m of msgs) {
      const msgId = String(m.id || '').trim();
      const bookingRef = String(m.bookingId || '').trim();
      const body = String(m.message || '').trim();
      if (!msgId || !bookingRef || !body) continue;

      let localResId = opts.b24BookingToLocalId?.get(bookingRef);
      if (!localResId) {
        const found = findRes.get(bookingRef) as { id: number } | undefined;
        localResId = found?.id;
      }
      if (!localResId) continue;

      const source = String(m.source || 'guest').toLowerCase();
      const direction = source === 'guest' ? 'guest' : 'host';
      const sentAt = String(m.time || opts.nowIso);
      const info = upsertMsg.run(msgId, localResId, direction, source, sentAt, body);
      if (Number(info.changes) > 0) {
        inserted++;
        touchedResIds.add(localResId);
        if (direction === 'guest') {
          const sentMs = parseBeds24TimestampMs(sentAt);
          if (!opts.allowClearRnrOnRecentOnly || !Number.isFinite(sentMs) || sentMs >= recentCutoffMs) {
            newGuestMsgResIds.add(localResId);
          }
        }
      }
      checked++;
    }

    const isDefaultRnrRes = (rid: number): boolean => {
      if (defaultRnrPropIds.size === 0) return false;
      const row = getResPropId.get(rid) as { property_id: number } | undefined;
      return Boolean(row && defaultRnrPropIds.has(row.property_id));
    };

    for (const rid of newGuestMsgResIds) {
      if (isDefaultRnrRes(rid)) {
        keepRnrActive.run(rid);
      } else {
        clearRnr.run(rid);
      }
    }
    for (const rid of touchedResIds) {
      if (isDefaultRnrRes(rid)) {
        restoreEnquiryKeepRnr.run(rid);
      } else {
        restoreEnquiry.run(rid);
      }
      recomputeNeedsReply.run(rid);
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { checked, inserted };
}

/**
 * Lightweight message-only read-only poll for fast background polling (default every 3 min).
 */
export async function syncMessagesOnly(db: DatabaseSync): Promise<{ messagesChecked: number; inserted: number }> {
  if (!isBeds24Configured()) {
    return { messagesChecked: 0, inserted: 0 };
  }

  const now = new Date().toISOString();
  const defaultRnrPropIds = getDefaultRnrPropertyIds(db);
  const b24PropIds = new Set<string>(
    (db.prepare('SELECT DISTINCT beds24_property_id FROM properties WHERE beds24_property_id IS NOT NULL').all() as Array<{
      beds24_property_id: string;
    }>).map((r) => r.beds24_property_id)
  );

  let messagesChecked = 0;
  let inserted = 0;

  try {
    for (const pId of b24PropIds) {
      // Delta-only message poll: last 1 day (instead of 7 days) + reserve 35 credits for manual actions
      const msgs = await beds24GetAllPages(
        `${BEDS24_BASE_URL}/bookings/messages?propertyId=${encodeURIComponent(pId)}&maxAge=1`,
        3,
        35
      );
      const batch = ingestBeds24MessageBatch(db, msgs, {
        nowIso: now,
        allowClearRnrOnRecentOnly: false,
        defaultRnrPropertyIds: defaultRnrPropIds,
      });
      messagesChecked += batch.checked;
      inserted += batch.inserted;
    }
  } catch (err) {
    if (inserted > 0) {
      emitAppEvent({ type: 'sync_completed' });
      scheduleInstantMirrorUpdate(db);
    }
    throw err;
  }

  retireStaleEnquiries(db);
  autoArchiveCompletedReservations(db);
  if (inserted > 0) {
    emitAppEvent({ type: 'sync_completed' });
    scheduleInstantMirrorUpdate(db);
  }

  return { messagesChecked, inserted };
}
