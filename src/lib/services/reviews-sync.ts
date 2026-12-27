import type { DatabaseSync } from 'node:sqlite';
import type { UserSessionInfo } from '../types';
import { emitAppEvent } from './events';
import { completeJob, createJob, markJobRunning } from './jobs';
import { ingestDownloadedReviews, type IncomingReviewRecord } from './reports';

const BEDS24_BASE_URL = 'https://beds24.com/api/v2';
const REVIEWS_SYNC_INTERVAL_MS = 6 * 3_600_000; // 6 hours
const DELTA_OVERLAP_DAYS = 14;
const DEFAULT_INITIAL_LOOKBACK_DAYS = 60;

interface TokenCache {
  token: string;
  expiresAtMs: number;
}

const globalForReviewsSync = globalThis as unknown as {
  __strB24ChannelsToken?: TokenCache;
  __strReviewsSyncInFlight?: boolean;
};

export interface Beds24AirbnbReviewRaw {
  id?: string | number;
  reviewer_role?: string;
  reservation_confirmation_code?: string | null;
  hidden?: boolean;
  submitted?: boolean;
  overall_rating?: number | null;
  public_review?: string | null;
  private_feedback?: string | null;
  public_response?: string | null;
  response?: string | null;
  submitted_at?: string | null;
  first_completed_at?: string | null;
  category_ratings?: Array<{ category?: string; rating?: number | null }> | null;
}

export interface Beds24BookingReviewRaw {
  review_id?: string | number;
  created_timestamp?: string | null;
  last_change_timestamp?: string | null;
  reservation_id?: string | number | null;
  content?: {
    headline?: string | null;
    positive?: string | null;
    negative?: string | null;
    language_code?: string | null;
  } | null;
  scoring?: {
    facilities?: number | null;
    comfort?: number | null;
    staff?: number | null;
    value?: number | null;
    clean?: number | null;
    location?: number | null;
    review_score?: number | null;
  } | null;
  reviewer?: {
    name?: string | null;
    country_code?: string | null;
  } | null;
  reply?: {
    text?: string | null;
    last_change_timestamp?: string | null;
  } | null;
}

export interface ReviewsSyncSummary {
  skipped?: boolean;
  reason?: string;
  fromDate: string;
  airbnbFetched: number;
  bookingFetched: number;
  inserted: number;
  updated: number;
  autoTriggeredGroups: string[];
  errors: string[];
}

export function isBeds24ReviewsConfigured(): boolean {
  return Boolean(
    process.env.BEDS24_CHANNELS_REFRESH_TOKEN && process.env.BEDS24_CHANNELS_REFRESH_TOKEN.trim().length > 10
  );
}

function readSettingValue(db: DatabaseSync, key: string): string | null {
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
}

function writeSettingValue(db: DatabaseSync, key: string, value: string | null): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(key, JSON.stringify(value), now);
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function getBeds24ChannelsAccessToken(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (
    !forceRefresh &&
    globalForReviewsSync.__strB24ChannelsToken &&
    globalForReviewsSync.__strB24ChannelsToken.expiresAtMs - 300_000 > now
  ) {
    return globalForReviewsSync.__strB24ChannelsToken.token;
  }

  const refreshToken = process.env.BEDS24_CHANNELS_REFRESH_TOKEN?.trim();
  if (!refreshToken) {
    throw new Error('Missing BEDS24_CHANNELS_REFRESH_TOKEN in server environment');
  }

  const res = await fetch(`${BEDS24_BASE_URL}/authentication/token`, {
    method: 'GET',
    headers: { refreshToken, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Beds24 channels token exchange failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { token?: string; expiresIn?: number };
  if (!data.token) {
    throw new Error('Beds24 channels token response missing access token');
  }
  globalForReviewsSync.__strB24ChannelsToken = {
    token: data.token,
    expiresAtMs: now + Math.max(300, Number(data.expiresIn || 3600)) * 1000,
  };
  return data.token;
}

async function fetchBeds24ChannelJson<T>(url: string): Promise<T[]> {
  let token = await getBeds24ChannelsAccessToken(false);
  let res = await fetch(url, {
    method: 'GET',
    headers: { token, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401) {
    token = await getBeds24ChannelsAccessToken(true);
    res = await fetch(url, {
      method: 'GET',
      headers: { token, accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
  }
  if (!res.ok) {
    const snippet = (await res.text().catch(() => '')).slice(0, 180);
    throw new Error(`HTTP ${res.status}: ${snippet}`);
  }
  const json = (await res.json()) as { data?: T[] } | T[];
  if (Array.isArray(json)) return json;
  return Array.isArray(json?.data) ? json.data : [];
}

/**
 * Computes delta-only lookback start date (`YYYY-MM-DD`):
 * Uses `MAX(review_date) - 14 days` so background runs only fetch recent/new reviews
 * while catching late host replies or edits cleanly.
 */
export function computeReviewsDeltaFromDate(db: DatabaseSync, nowMs = Date.now(), explicitFrom?: string): string {
  if (explicitFrom && /^\d{4}-\d{2}-\d{2}$/.test(explicitFrom)) {
    return explicitFrom;
  }
  const row = db.prepare(`SELECT MAX(review_date) AS latest FROM reviews`).get() as { latest?: string | null } | undefined;
  const latest = row?.latest;
  if (latest && /^\d{4}-\d{2}-\d{2}$/.test(latest)) {
    const latestMs = Date.parse(`${latest}T00:00:00Z`);
    if (Number.isFinite(latestMs)) {
      const fromMs = latestMs - DELTA_OVERLAP_DAYS * 86_400_000;
      return new Date(fromMs).toISOString().slice(0, 10);
    }
  }
  return new Date(nowMs - DEFAULT_INITIAL_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
}

export function mapAirbnbReviewRecord(
  raw: Beds24AirbnbReviewRaw,
  propertyId: number,
  reservationLookup?: { beds24Ref: string; guestName: string } | null
): IncomingReviewRecord | null {
  if (!raw || raw.id === undefined || raw.id === null) return null;
  // Strictly ingest guest-written submitted public reviews (skip host-to-guest reviews)
  if (raw.reviewer_role && raw.reviewer_role.toLowerCase() !== 'guest') return null;
  if (raw.submitted === false || raw.hidden === true) return null;

  let cleanliness: number | null = null;
  let location: number | null = null;
  let valueScore: number | null = null;
  let accuracy: number | null = null;
  let checkinScore: number | null = null;
  let communicationScore: number | null = null;

  for (const c of raw.category_ratings || []) {
    const cat = (c.category || '').toLowerCase();
    const val = numOrNull(c.rating);
    if (!val) continue;
    if (cat === 'cleanliness') cleanliness = val;
    else if (cat === 'location') location = val;
    else if (cat === 'value') valueScore = val;
    else if (cat === 'accuracy') accuracy = val;
    else if (cat === 'checkin' || cat === 'check_in') checkinScore = val;
    else if (cat === 'communication') communicationScore = val;
  }

  const reviewDate = (raw.submitted_at || raw.first_completed_at || new Date().toISOString()).slice(0, 10);
  const privateNote = raw.private_feedback?.trim();
  const hostReply = (raw.public_response || raw.response || '').trim() || null;

  return {
    propertyId,
    ota: 'ABB',
    externalReviewId: String(raw.id),
    reservationNo: raw.reservation_confirmation_code?.trim() || null,
    beds24Ref: reservationLookup?.beds24Ref || null,
    reviewDate,
    reviewerName: reservationLookup?.guestName || null,
    overallScore: numOrNull(raw.overall_rating),
    scoreScale: 5,
    comments: raw.public_review?.trim() || null,
    negativeText: privateNote ? `[Private] ${privateNote}` : null,
    cleanliness,
    location,
    valueScore,
    accuracy,
    checkinScore,
    communicationScore,
    hostReply,
  };
}

export function mapBookingReviewRecord(
  raw: Beds24BookingReviewRaw,
  propertyId: number,
  beds24Ref?: string | null
): IncomingReviewRecord | null {
  if (!raw || raw.review_id === undefined || raw.review_id === null) return null;
  const reviewDate = (raw.created_timestamp || raw.last_change_timestamp || new Date().toISOString()).slice(0, 10);
  const hostReply = raw.reply?.text?.trim() || null;
  const replyDate = raw.reply?.last_change_timestamp?.slice(0, 10) || null;
  const country = raw.reviewer?.country_code?.trim();

  return {
    propertyId,
    ota: 'BKG',
    externalReviewId: String(raw.review_id),
    reservationNo: raw.reservation_id !== undefined && raw.reservation_id !== null ? String(raw.reservation_id) : null,
    beds24Ref: beds24Ref || null,
    reviewDate,
    language: raw.content?.language_code?.trim() || null,
    reviewerName: raw.reviewer?.name?.trim() || null,
    reviewerCountry: country ? country.toUpperCase() : null,
    overallScore: numOrNull(raw.scoring?.review_score),
    scoreScale: 10,
    comments: raw.content?.headline?.trim() || null,
    positiveText: raw.content?.positive?.trim() || null,
    negativeText: raw.content?.negative?.trim() || null,
    cleanliness: numOrNull(raw.scoring?.clean),
    location: numOrNull(raw.scoring?.location),
    valueScore: numOrNull(raw.scoring?.value),
    comfortScore: numOrNull(raw.scoring?.comfort),
    facilitiesScore: numOrNull(raw.scoring?.facilities),
    staffScore: numOrNull(raw.scoring?.staff),
    hostReply,
    replyDate,
  };
}

export interface SyncReviewsDeps {
  fetchAirbnb?: (roomId: string, fromDate: string) => Promise<Beds24AirbnbReviewRaw[]>;
  fetchBooking?: (propertyId: string, fromDate: string) => Promise<Beds24BookingReviewRaw[]>;
  nowMs?: number;
}

/**
 * Delta-syncs Airbnb & Booking.com reviews from Beds24 API V2 for all active properties.
 * Automatically upserts all 9 sub-scores, resolves multi-room units via reservation_no,
 * triggers background AI analysis for groups with new reviews, and records sync health.
 */
export async function syncReviewsFromBeds24(
  db: DatabaseSync,
  user: UserSessionInfo,
  opts: { fromDate?: string; triggerSource?: 'manual' | 'scheduler' } = {},
  deps: SyncReviewsDeps = {}
): Promise<ReviewsSyncSummary> {
  if (!deps.fetchAirbnb && !deps.fetchBooking && !isBeds24ReviewsConfigured()) {
    return {
      skipped: true,
      reason: 'Beds24 Channels token not configured',
      fromDate: '',
      airbnbFetched: 0,
      bookingFetched: 0,
      inserted: 0,
      updated: 0,
      autoTriggeredGroups: [],
      errors: [],
    };
  }

  const fromDate = computeReviewsDeltaFromDate(db, deps.nowMs, opts.fromDate);
  const { job } = createJob(db, {
    lane: 'slow',
    action: 'reviews_sync',
    targetLabel: `Reviews Sync (${fromDate}→)`,
    createdBy: user.email,
  });
  markJobRunning(db, job.id);

  const props = db
    .prepare(
      `SELECT id, code, beds24_property_id, beds24_room_id
       FROM properties
       WHERE active = 1
       ORDER BY id ASC`
    )
    .all() as Array<{
    id: number;
    code: string;
    beds24_property_id: string | null;
    beds24_room_id: string | null;
  }>;

  const allowedSet = user.role === 'owner' ? null : new Set(user.allowedPropertyIds);
  const scopedProps = allowedSet ? props.filter((p) => allowedSet.has(p.id)) : props;

  const lookupResByNo = db.prepare(
    `SELECT property_id, beds24_ref, guest_first, guest_last
     FROM reservations
     WHERE reservation_no = ?
     ORDER BY id DESC
     LIMIT 1`
  );

  const fetchAirbnb =
    deps.fetchAirbnb ??
    ((roomId: string, from: string) =>
      fetchBeds24ChannelJson<Beds24AirbnbReviewRaw>(
        `${BEDS24_BASE_URL}/channels/airbnb/reviews?roomId=${encodeURIComponent(roomId)}&from=${encodeURIComponent(from)}`
      ));

  const fetchBooking =
    deps.fetchBooking ??
    ((b24PropId: string, from: string) =>
      fetchBeds24ChannelJson<Beds24BookingReviewRaw>(
        `${BEDS24_BASE_URL}/channels/booking/reviews?propertyId=${encodeURIComponent(b24PropId)}&from=${encodeURIComponent(from)}`
      ));

  const incoming: IncomingReviewRecord[] = [];
  const errors: string[] = [];
  let airbnbFetched = 0;
  let bookingFetched = 0;

  // 1. Airbnb reviews — fetched per unique roomId
  const seenRoomIds = new Set<string>();
  for (const p of scopedProps) {
    const roomId = p.beds24_room_id?.trim();
    if (!roomId || seenRoomIds.has(roomId)) continue;
    seenRoomIds.add(roomId);
    try {
      const rawList = await fetchAirbnb(roomId, fromDate);
      airbnbFetched += rawList.length;
      for (const raw of rawList) {
        const resNo = raw.reservation_confirmation_code?.trim();
        let resMatch: { beds24Ref: string; guestName: string } | null = null;
        if (resNo) {
          const r = lookupResByNo.get(resNo) as
            | { property_id: number; beds24_ref: string; guest_first: string | null; guest_last: string | null }
            | undefined;
          if (r) {
            resMatch = {
              beds24Ref: r.beds24_ref,
              guestName: `${r.guest_first || ''} ${r.guest_last || ''}`.trim(),
            };
          }
        }
        const mapped = mapAirbnbReviewRecord(raw, p.id, resMatch);
        if (mapped) incoming.push(mapped);
      }
    } catch (err) {
      errors.push(`Airbnb ${p.code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. Booking.com reviews — fetched per unique beds24_property_id (8 calls total across 14 units)
  const propsByB24PropId = new Map<string, typeof scopedProps>();
  for (const p of scopedProps) {
    const pid = p.beds24_property_id?.trim();
    if (!pid) continue;
    const list = propsByB24PropId.get(pid) ?? [];
    list.push(p);
    propsByB24PropId.set(pid, list);
  }

  for (const [b24PropId, groupProps] of propsByB24PropId.entries()) {
    const primaryProp = groupProps[0];
    const groupPropIds = new Set(groupProps.map((gp) => gp.id));
    try {
      const rawList = await fetchBooking(b24PropId, fromDate);
      bookingFetched += rawList.length;
      for (const raw of rawList) {
        let resolvedPropId = primaryProp.id;
        let beds24Ref: string | null = null;
        if (raw.reservation_id !== undefined && raw.reservation_id !== null) {
          const r = lookupResByNo.get(String(raw.reservation_id)) as
            | { property_id: number; beds24_ref: string }
            | undefined;
          if (r) {
            beds24Ref = r.beds24_ref;
            if (groupPropIds.has(r.property_id)) {
              resolvedPropId = r.property_id;
            }
          }
        }
        const mapped = mapBookingReviewRecord(raw, resolvedPropId, beds24Ref);
        if (mapped) incoming.push(mapped);
      }
    } catch (err) {
      errors.push(`Booking.com ${primaryProp.code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let inserted = 0;
  let updated = 0;
  let autoTriggeredGroups: string[] = [];

  try {
    if (incoming.length > 0) {
      const ingestRes = ingestDownloadedReviews(db, user, incoming);
      inserted = ingestRes.inserted;
      updated = ingestRes.updated;
      autoTriggeredGroups = ingestRes.autoTriggeredGroups;
    }

    const nowIso = new Date().toISOString();
    writeSettingValue(db, 'last_reviews_sync_at', nowIso);
    writeSettingValue(db, 'last_reviews_sync_error', errors.length ? errors.slice(0, 3).join(' | ') : null);

    const summaryText = `Synced ${inserted} new, ${updated} updated (${airbnbFetched} ABB + ${bookingFetched} BKG checked from ${fromDate})${
      errors.length ? ` · ${errors.length} warning(s)` : ''
    }`;
    completeJob(db, job.id, {
      status: errors.length && incoming.length === 0 ? 'failed' : 'completed',
      summary: summaryText,
      errorMessage: errors.length && incoming.length === 0 ? errors[0] : undefined,
      detail: { fromDate, airbnbFetched, bookingFetched, inserted, updated, autoTriggeredGroups, errors },
    });

    if (inserted > 0 || updated > 0) {
      emitAppEvent({ type: 'reviews_updated' });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeSettingValue(db, 'last_reviews_sync_error', msg);
    completeJob(db, job.id, { status: 'failed', errorMessage: msg });
    throw err;
  }

  return {
    fromDate,
    airbnbFetched,
    bookingFetched,
    inserted,
    updated,
    autoTriggeredGroups,
    errors,
  };
}

/**
 * Throttled 6-hour background review sync invoked from the main scheduler loop.
 */
export async function maybeSyncBeds24Reviews(db: DatabaseSync): Promise<ReviewsSyncSummary | null> {
  if (!isBeds24ReviewsConfigured() || globalForReviewsSync.__strReviewsSyncInFlight) {
    return null;
  }
  const lastSyncIso = readSettingValue(db, 'last_reviews_sync_at');
  if (lastSyncIso) {
    const lastMs = Date.parse(lastSyncIso);
    if (Number.isFinite(lastMs) && Date.now() - lastMs < REVIEWS_SYNC_INTERVAL_MS) {
      return null;
    }
  }

  globalForReviewsSync.__strReviewsSyncInFlight = true;
  try {
    const systemOwner: UserSessionInfo = {
      id: 0,
      email: 'scheduler@str.local',
      name: 'Scheduler',
      role: 'owner',
      uiLang: 'en',
      canPostPrices: false,
      allowedPropertyIds: [],
    };
    return await syncReviewsFromBeds24(db, systemOwner, { triggerSource: 'scheduler' });
  } catch {
    return null;
  } finally {
    globalForReviewsSync.__strReviewsSyncInFlight = false;
  }
}
