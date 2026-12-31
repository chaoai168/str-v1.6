import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '@/lib/db';
import { CheckinHttpError, type HostCheckinGuest, REGISTER_SEARCH_SCAN_CAP } from '@/lib/services/checkin';
import { decryptPii, isCheckinCryptoConfigured, todayJstDate } from '@/lib/services/checkin-crypto';

export type RegisterCheckinStatus = 'verified' | 'submitted' | 'none' | 'purged';
export type RegisterScope = 'all' | 'past';

export interface RegisterListItem {
  recordKey: string; // "res:<id>" or "sub:<id>"
  reservationId: number | null;
  submissionId: number | null;
  propertyId: number | null;
  propertyName: string;
  ota: string | null;
  reservationNo: string;
  checkinDate: string;
  checkoutDate: string;
  nights: number;
  guestName: string;
  adults: number | null;
  children: number | null;
  infants: number | null;
  guestCount: number;
  checkinStatus: RegisterCheckinStatus;
  passportsUploaded: number;
  passportsRequired: number;
  payout: number | null; // Server-stripped to null for non-owners
  retainUntil: string | null;
}

export interface RegisterListResult {
  items: RegisterListItem[];
  total: number;
  page: number;
  pageSize: number;
  truncated: boolean;
}

export interface RegisterStageInfo {
  stageKey: string;
  state: string;
  sentAt: string | null;
}

export interface RegisterRecordDetail {
  recordKey: string;
  reservationId: number | null;
  submissionId: number | null;
  propertyId: number | null;
  propertyName: string;
  permitNo: string;
  reservationNo: string;
  beds24Ref: string | null;
  ota: string | null;
  reservationStatus: string | null;
  cleanStatus: string | null;
  checkinDate: string;
  checkoutDate: string;
  nights: number;
  guestName: string;
  guestLang: string | null;
  adults: number | null;
  children: number | null;
  infants: number | null;
  actTtl: number | null;
  email: string | null;
  phone: string | null;
  country: string | null;
  manualNotes: string;
  actNote: string | null;
  reminderAtJst: string | null;
  reminderSentAt: string | null;
  financials: {
    payout: number | null;
    subtotal: number | null;
    cleaningFee: number | null;
    commission: number | null;
    mgmtFee: number | null;
    margin: number | null;
    actClean: number | null;
  } | null; // Server-stripped to null for non-owners
  stages: RegisterStageInfo[];
  messageCount: number;
  checkinStatus: RegisterCheckinStatus;
  canCopyCheckinLink: boolean;
  checkin: {
    submissionId: number;
    version: number;
    status: 'submitted' | 'verified';
    reportedGuestCount: number;
    submittedAt: string;
    verifiedBy: string | null;
    verifiedAt: string | null;
    retainUntil: string;
    canEdit: boolean;
    guests: HostCheckinGuest[];
  } | null;
}

export interface RegisterMessageItem {
  id: number;
  direction: 'guest' | 'host';
  source: string;
  sentAt: string;
  bodyOriginal: string;
  bodyEn: string | null;
  bodyJa: string | null;
}

function safeDecryptRegisterPii(val: string | null | undefined): string {
  if (!val) return '';
  try {
    return decryptPii(val);
  } catch {
    return '[LOCKED]';
  }
}

function escapeSqlLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function mapCheckinStatus(
  subId: number | null | undefined,
  subStatus: string | null | undefined,
  purgedAt: string | null | undefined
): RegisterCheckinStatus {
  if (!subId) return 'none';
  if (purgedAt) return 'purged';
  if (subStatus === 'verified') return 'verified';
  return 'submitted'; // Maps both 'submitted' and legacy 'reopened' -> 'submitted'
}

function assertScopeAccess(
  propertyId: number | null,
  actorRole: 'owner' | 'manager' | 'cleaner',
  allowedPropertyIds: number[] | null
): void {
  if (actorRole === 'cleaner') {
    throw new CheckinHttpError(403, 'FORBIDDEN', 'Forbidden');
  }
  if (actorRole === 'owner') return;
  if (!propertyId || !Array.isArray(allowedPropertyIds) || !allowedPropertyIds.includes(propertyId)) {
    throw new CheckinHttpError(403, 'FORBIDDEN', 'You do not have access to this property record.');
  }
}

export function parseRegisterKey(raw: string | null | undefined): { type: 'res' | 'sub'; id: number } | null {
  const s = String(raw || '').trim();
  const match = /^(res|sub):(\d+)$/.exec(s);
  if (!match) return null;
  const id = Number(match[2]);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { type: match[1] as 'res' | 'sub', id };
}

/**
 * Unified paginated list of ALL confirmed & archived reservations (plus orphaned statutory check-in submissions).
 * - Fix #1: Strips payout to null for non-owners.
 * - Fix #3: Zero-orphan fast path queries reservations directly with idx_res_register_order (no UNION ALL temp sort).
 * - Fix #4: Two-step ID-only hybrid search with SQL LIKE escaping + 10,000 encrypted scan cap.
 * - Fix #5: Shows 'purged' on 3-year expired stays instead of 'none', maps 'reopened' -> 'submitted'.
 * - Fix #6: Graceful '[LOCKED]' fallback if CHECKIN_PII_KEY is unset.
 */
export function listAllReservationsRegister(
  db: DatabaseSync,
  options: {
    actorRole?: 'owner' | 'manager' | 'cleaner';
    allowedPropertyIds?: number[] | null;
    propertyId?: number | null;
    fromDate?: string | null;
    toDate?: string | null;
    scope?: RegisterScope;
    checkinStatus?: 'all' | RegisterCheckinStatus;
    q?: string | null;
    page?: number;
    pageSize?: number;
    nowMs?: number;
  } = {}
): RegisterListResult {
  const actorRole = options.actorRole ?? 'owner';
  if (actorRole === 'cleaner') {
    throw new CheckinHttpError(403, 'FORBIDDEN', 'Forbidden');
  }

  const page = Math.max(1, Math.floor(Number(options.page) || 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(options.pageSize) || 50)));
  const scope: RegisterScope = options.scope === 'past' ? 'past' : 'all';
  const checkinStatus = options.checkinStatus || 'all';
  const qRaw = String(options.q || '').trim();
  const qLower = qRaw.length >= 2 ? qRaw.toLowerCase() : '';
  const todayJst = todayJstDate(options.nowMs ?? Date.now());
  const isOwner = actorRole === 'owner';

  if (Array.isArray(options.allowedPropertyIds) && options.allowedPropertyIds.length === 0) {
    return { items: [], total: 0, page, pageSize, truncated: false };
  }

  // Build reservation WHERE clause
  const resWhere: string[] = [`r.status IN ('confirmed', 'archived')`];
  const resParams: Array<string | number> = [];

  if (options.propertyId) {
    resWhere.push('r.property_id = ?');
    resParams.push(options.propertyId);
  }
  if (options.fromDate) {
    resWhere.push('r.checkin >= ?');
    resParams.push(options.fromDate);
  }
  if (options.toDate) {
    resWhere.push('r.checkin <= ?');
    resParams.push(options.toDate);
  }
  if (scope === 'past') {
    resWhere.push('r.checkout < ?');
    resParams.push(todayJst);
  }
  if (Array.isArray(options.allowedPropertyIds)) {
    const ph = options.allowedPropertyIds.map(() => '?').join(',');
    resWhere.push(`r.property_id IN (${ph})`);
    resParams.push(...options.allowedPropertyIds);
  }

  const subJoin = `
    LEFT JOIN checkin_submissions s
      ON s.reservation_id = r.id
     AND s.is_latest = 1
     AND s.cancelled_detected_at IS NULL
  `;

  if (checkinStatus === 'verified') {
    resWhere.push(`s.id IS NOT NULL AND s.purged_at IS NULL AND s.status = 'verified'`);
  } else if (checkinStatus === 'submitted') {
    resWhere.push(`s.id IS NOT NULL AND s.purged_at IS NULL AND s.status IN ('submitted', 'reopened')`);
  } else if (checkinStatus === 'purged') {
    resWhere.push(`s.id IS NOT NULL AND s.purged_at IS NOT NULL`);
  } else if (checkinStatus === 'none') {
    resWhere.push(`s.id IS NULL`);
  }

  // Build orphan WHERE clause (only when checkinStatus can match unpurged submissions)
  const canIncludeOrphans = checkinStatus !== 'none' && checkinStatus !== 'purged';
  const orphanWhere: string[] = [
    's.reservation_id IS NULL',
    's.is_latest = 1',
    's.purged_at IS NULL',
    's.cancelled_detected_at IS NULL',
  ];
  const orphanParams: Array<string | number> = [];

  if (options.propertyId) {
    orphanWhere.push('s.property_id = ?');
    orphanParams.push(options.propertyId);
  }
  if (options.fromDate) {
    orphanWhere.push('s.checkin_date >= ?');
    orphanParams.push(options.fromDate);
  }
  if (options.toDate) {
    orphanWhere.push('s.checkin_date <= ?');
    orphanParams.push(options.toDate);
  }
  if (scope === 'past') {
    orphanWhere.push('s.checkout_date < ?');
    orphanParams.push(todayJst);
  }
  if (checkinStatus === 'verified') {
    orphanWhere.push(`s.status = 'verified'`);
  } else if (checkinStatus === 'submitted') {
    orphanWhere.push(`s.status IN ('submitted', 'reopened')`);
  }
  if (Array.isArray(options.allowedPropertyIds)) {
    const ph = options.allowedPropertyIds.map(() => '?').join(',');
    orphanWhere.push(`s.property_id IN (${ph})`);
    orphanParams.push(...options.allowedPropertyIds);
  } else if (!isOwner) {
    orphanWhere.push('1 = 0');
  }

  const orphanCount = canIncludeOrphans
    ? ((db
        .prepare(`SELECT COUNT(*) AS cnt FROM checkin_submissions s WHERE ${orphanWhere.join(' AND ')}`)
        .get(...orphanParams) as { cnt: number })?.cnt ?? 0)
    : 0;

  type KeyRow = { record_type: 0 | 1; entity_id: number; sort_checkin: string };

  const hydratePage = (pageKeys: KeyRow[]): RegisterListItem[] => {
    if (pageKeys.length === 0) return [];
    const resIds = pageKeys.filter((k) => k.record_type === 0).map((k) => k.entity_id);
    const subOrphanIds = pageKeys.filter((k) => k.record_type === 1).map((k) => k.entity_id);

    const resMap = new Map<number, RegisterListItem>();
    const allSubIds: number[] = [...subOrphanIds];

    if (resIds.length > 0) {
      const ph = resIds.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT r.id, r.property_id, p.name_en AS property_name, r.ota, r.reservation_no,
                  r.checkin, r.checkout, r.nights, r.guest_first, r.guest_last,
                  r.adults, r.children, r.infants, r.payout,
                  s.id AS sub_id, s.status AS sub_status, s.purged_at AS sub_purged_at,
                  s.reported_guest_count AS sub_guest_count, s.retain_until AS sub_retain_until
           FROM reservations r
           JOIN properties p ON p.id = r.property_id
           ${subJoin}
           WHERE r.id IN (${ph})`
        )
        .all(...resIds) as Array<{
        id: number;
        property_id: number;
        property_name: string;
        ota: string;
        reservation_no: string;
        checkin: string;
        checkout: string;
        nights: number;
        guest_first: string;
        guest_last: string;
        adults: number;
        children: number;
        infants: number;
        payout: number | null;
        sub_id: number | null;
        sub_status: string | null;
        sub_purged_at: string | null;
        sub_guest_count: number | null;
        sub_retain_until: string | null;
      }>;

      for (const r of rows) {
        const cStatus = mapCheckinStatus(r.sub_id, r.sub_status, r.sub_purged_at);
        if (r.sub_id && !r.sub_purged_at) allSubIds.push(r.sub_id);
        const otaName = `${r.guest_first || ''} ${r.guest_last || ''}`.trim() || '—';
        resMap.set(r.id, {
          recordKey: `res:${r.id}`,
          reservationId: r.id,
          submissionId: r.sub_id && !r.sub_purged_at ? r.sub_id : null,
          propertyId: r.property_id,
          propertyName: r.property_name,
          ota: r.ota,
          reservationNo: r.reservation_no,
          checkinDate: r.checkin,
          checkoutDate: r.checkout,
          nights: r.nights,
          guestName: otaName,
          adults: r.adults,
          children: r.children,
          infants: r.infants,
          guestCount: r.sub_guest_count ?? Math.max(1, (r.adults || 0) + (r.children || 0) + (r.infants || 0)),
          checkinStatus: cStatus,
          passportsUploaded: 0,
          passportsRequired: 0,
          payout: isOwner ? r.payout : null,
          retainUntil: r.sub_retain_until ?? null,
        });
      }
    }

    const orphanMap = new Map<number, RegisterListItem>();
    if (subOrphanIds.length > 0) {
      const ph = subOrphanIds.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT s.id, s.property_id, s.property_name, s.reservation_no,
                  s.checkin_date, s.checkout_date, s.status, s.reported_guest_count, s.retain_until
           FROM checkin_submissions s
           WHERE s.id IN (${ph})`
        )
        .all(...subOrphanIds) as Array<{
        id: number;
        property_id: number | null;
        property_name: string;
        reservation_no: string;
        checkin_date: string;
        checkout_date: string;
        status: string;
        reported_guest_count: number;
        retain_until: string;
      }>;

      for (const s of rows) {
        const nights = Math.max(
          1,
          Math.round((Date.parse(`${s.checkout_date}T00:00:00Z`) - Date.parse(`${s.checkin_date}T00:00:00Z`)) / 86_400_000) || 1
        );
        orphanMap.set(s.id, {
          recordKey: `sub:${s.id}`,
          reservationId: null,
          submissionId: s.id,
          propertyId: s.property_id,
          propertyName: s.property_name,
          ota: null,
          reservationNo: s.reservation_no,
          checkinDate: s.checkin_date,
          checkoutDate: s.checkout_date,
          nights,
          guestName: '—',
          adults: null,
          children: null,
          infants: null,
          guestCount: s.reported_guest_count,
          checkinStatus: mapCheckinStatus(s.id, s.status, null),
          passportsUploaded: 0,
          passportsRequired: 0,
          payout: null,
          retainUntil: s.retain_until,
        });
      }
    }

    // Hydrate passport counts + orphan lead guest names ONLY for the <=50 displayed submissions
    if (allSubIds.length > 0) {
      const ph = allSubIds.map(() => '?').join(',');
      const aggRows = db
        .prepare(
          `SELECT submission_id,
                  COUNT(*) AS guest_count,
                  SUM(CASE WHEN residency = 'non_resident' THEN 1 ELSE 0 END) AS passports_required,
                  SUM(CASE WHEN passport_r2_key IS NOT NULL THEN 1 ELSE 0 END) AS passports_uploaded
           FROM checkin_guests
           WHERE submission_id IN (${ph})
           GROUP BY submission_id`
        )
        .all(...allSubIds) as Array<{
        submission_id: number;
        guest_count: number;
        passports_required: number;
        passports_uploaded: number;
      }>;
      const aggMap = new Map(aggRows.map((a) => [a.submission_id, a]));

      let orphanLeadMap = new Map<number, string>();
      if (subOrphanIds.length > 0) {
        const oph = subOrphanIds.map(() => '?').join(',');
        const leads = db
          .prepare(`SELECT submission_id, full_name_enc FROM checkin_guests WHERE submission_id IN (${oph}) AND guest_index = 1`)
          .all(...subOrphanIds) as Array<{ submission_id: number; full_name_enc: string }>;
        orphanLeadMap = new Map(leads.map((l) => [l.submission_id, safeDecryptRegisterPii(l.full_name_enc)]));
      }

      for (const item of resMap.values()) {
        if (item.submissionId) {
          const agg = aggMap.get(item.submissionId);
          if (agg) {
            item.guestCount = agg.guest_count;
            item.passportsRequired = agg.passports_required;
            item.passportsUploaded = agg.passports_uploaded;
          }
        }
      }
      for (const item of orphanMap.values()) {
        if (item.submissionId) {
          const agg = aggMap.get(item.submissionId);
          if (agg) {
            item.guestCount = agg.guest_count;
            item.passportsRequired = agg.passports_required;
            item.passportsUploaded = agg.passports_uploaded;
          }
          const lead = orphanLeadMap.get(item.submissionId);
          if (lead) item.guestName = lead;
        }
      }
    }

    const ordered: RegisterListItem[] = [];
    for (const k of pageKeys) {
      const item = k.record_type === 0 ? resMap.get(k.entity_id) : orphanMap.get(k.entity_id);
      if (item) ordered.push(item);
    }
    return ordered;
  };

  // ========================================================================
  // FAST PATH (no search query): indexed pagination, zero UNION ALL when orphanCount === 0
  // ========================================================================
  if (!qLower) {
    const offset = (page - 1) * pageSize;
    const resWhereSql = resWhere.join(' AND ');

    if (orphanCount === 0) {
      const total =
        (db
          .prepare(`SELECT COUNT(*) AS cnt FROM reservations r ${subJoin} WHERE ${resWhereSql}`)
          .get(...resParams) as { cnt: number })?.cnt ?? 0;

      const pageKeys = db
        .prepare(
          `SELECT 0 AS record_type, r.id AS entity_id, r.checkin AS sort_checkin
           FROM reservations r
           ${subJoin}
           WHERE ${resWhereSql}
           ORDER BY r.checkin DESC, r.id DESC
           LIMIT ? OFFSET ?`
        )
        .all(...resParams, pageSize, offset) as KeyRow[];

      return { items: hydratePage(pageKeys), total, page, pageSize, truncated: false };
    }

    const resTotal =
      (db
        .prepare(`SELECT COUNT(*) AS cnt FROM reservations r ${subJoin} WHERE ${resWhereSql}`)
        .get(...resParams) as { cnt: number })?.cnt ?? 0;
    const total = resTotal + orphanCount;

    const pageKeys = db
      .prepare(
        `SELECT record_type, entity_id, sort_checkin FROM (
           SELECT 0 AS record_type, r.id AS entity_id, r.checkin AS sort_checkin
           FROM reservations r
           ${subJoin}
           WHERE ${resWhereSql}
           UNION ALL
           SELECT 1 AS record_type, s.id AS entity_id, s.checkin_date AS sort_checkin
           FROM checkin_submissions s
           WHERE ${orphanWhere.join(' AND ')}
         )
         ORDER BY sort_checkin DESC, record_type ASC, entity_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...resParams, ...orphanParams, pageSize, offset) as KeyRow[];

    return { items: hydratePage(pageKeys), total, page, pageSize, truncated: false };
  }

  // ========================================================================
  // HYBRID SEARCH PATH (q >= 2 chars):
  // Step 1: Plaintext SQL ID match on reservations (LIKE escaped)
  // Step 2: Encrypted guest name match ONLY on unmatched active submissions (cap 10,000)
  // ========================================================================
  const likePattern = `%${escapeSqlLike(qLower)}%`;
  const resWhereSql = resWhere.join(' AND ');

  const matchedResPlain = db
    .prepare(
      `SELECT 0 AS record_type, r.id AS entity_id, r.checkin AS sort_checkin
       FROM reservations r
       ${subJoin}
       WHERE ${resWhereSql}
         AND (
           LOWER(r.reservation_no) LIKE ? ESCAPE '\\'
           OR LOWER(r.beds24_ref) LIKE ? ESCAPE '\\'
           OR LOWER(TRIM(r.guest_first || ' ' || r.guest_last)) LIKE ? ESCAPE '\\'
           OR LOWER(COALESCE(r.email, '')) LIKE ? ESCAPE '\\'
           OR LOWER(COALESCE(r.phone, '')) LIKE ? ESCAPE '\\'
         )`
    )
    .all(...resParams, likePattern, likePattern, likePattern, likePattern, likePattern) as KeyRow[];

  const matchedResIds = new Set(matchedResPlain.map((r) => r.entity_id));
  const combined: KeyRow[] = [...matchedResPlain];

  // Step 2: Scan active submissions for encrypted guest names (and orphan reservation_no)
  let truncated = false;
  if (checkinStatus !== 'none' && checkinStatus !== 'purged') {
    const subScanWhere: string[] = [
      's.is_latest = 1',
      's.purged_at IS NULL',
      's.cancelled_detected_at IS NULL',
    ];
    const subScanParams: Array<string | number> = [];

    if (options.propertyId) {
      subScanWhere.push('s.property_id = ?');
      subScanParams.push(options.propertyId);
    }
    if (options.fromDate) {
      subScanWhere.push('s.checkin_date >= ?');
      subScanParams.push(options.fromDate);
    }
    if (options.toDate) {
      subScanWhere.push('s.checkin_date <= ?');
      subScanParams.push(options.toDate);
    }
    if (scope === 'past') {
      subScanWhere.push('s.checkout_date < ?');
      subScanParams.push(todayJst);
    }
    if (checkinStatus === 'verified') {
      subScanWhere.push(`s.status = 'verified'`);
    } else if (checkinStatus === 'submitted') {
      subScanWhere.push(`s.status IN ('submitted', 'reopened')`);
    }
    if (Array.isArray(options.allowedPropertyIds)) {
      const ph = options.allowedPropertyIds.map(() => '?').join(',');
      subScanWhere.push(`s.property_id IN (${ph})`);
      subScanParams.push(...options.allowedPropertyIds);
    }

    const scannedSubs = db
      .prepare(
        `SELECT s.id, s.reservation_id, s.reservation_no, s.checkin_date, r.status AS res_status
         FROM checkin_submissions s
         LEFT JOIN reservations r ON r.id = s.reservation_id
         WHERE ${subScanWhere.join(' AND ')}
           AND (s.reservation_id IS NULL OR r.status IN ('confirmed', 'archived'))
         ORDER BY s.checkin_date DESC, s.id DESC
         LIMIT ?`
      )
      .all(...subScanParams, REGISTER_SEARCH_SCAN_CAP + 1) as Array<{
      id: number;
      reservation_id: number | null;
      reservation_no: string;
      checkin_date: string;
      res_status: string | null;
    }>;

    if (scannedSubs.length > REGISTER_SEARCH_SCAN_CAP) {
      truncated = true;
    }
    const candidates = truncated ? scannedSubs.slice(0, REGISTER_SEARCH_SCAN_CAP) : scannedSubs;
    const guestNameStmt = db.prepare(
      `SELECT full_name_enc FROM checkin_guests WHERE submission_id = ? ORDER BY guest_index ASC`
    );

    for (const s of candidates) {
      if (s.reservation_id !== null && matchedResIds.has(s.reservation_id)) continue;
      if (s.reservation_id === null && !isOwner && !Array.isArray(options.allowedPropertyIds)) continue;

      let isMatch = s.reservation_id === null && s.reservation_no.toLowerCase().includes(qLower);
      if (!isMatch) {
        const gRows = guestNameStmt.all(s.id) as Array<{ full_name_enc: string }>;
        for (const g of gRows) {
          if (safeDecryptRegisterPii(g.full_name_enc).toLowerCase().includes(qLower)) {
            isMatch = true;
            break;
          }
        }
      }

      if (isMatch) {
        if (s.reservation_id !== null) {
          matchedResIds.add(s.reservation_id);
          combined.push({ record_type: 0, entity_id: s.reservation_id, sort_checkin: s.checkin_date });
        } else {
          combined.push({ record_type: 1, entity_id: s.id, sort_checkin: s.checkin_date });
        }
      }
    }
  }

  combined.sort((a, b) => {
    if (a.sort_checkin !== b.sort_checkin) return b.sort_checkin.localeCompare(a.sort_checkin);
    if (a.record_type !== b.record_type) return a.record_type - b.record_type;
    return b.entity_id - a.entity_id;
  });

  const total = combined.length;
  const offset = (page - 1) * pageSize;
  const pageKeys = combined.slice(offset, offset + pageSize);

  return {
    items: hydratePage(pageKeys),
    total,
    page,
    pageSize,
    truncated,
  };
}

/**
 * Loads full Reservation + Check-In detail for a single mutually-exclusive key ("res:<id>" | "sub:<id>").
 * - Fix #1: Strips all financials to null for non-owners.
 * - Fix #2: Single key prevents dual-param IDOR; logs zero-PII register_record_viewed.
 * - Fix #5: Returns 'purged' if 3-year expired; enables Copy Check-In Link only for confirmed non-past stays.
 * - Fix #6: Graceful '[LOCKED]' fallback if CHECKIN_PII_KEY is unset.
 */
export function getRegisterRecordDetail(
  db: DatabaseSync,
  keyRaw: string,
  actorEmail: string,
  options: {
    actorRole?: 'owner' | 'manager' | 'cleaner';
    allowedPropertyIds?: number[] | null;
    nowMs?: number;
  } = {}
): RegisterRecordDetail | null {
  const parsed = parseRegisterKey(keyRaw);
  if (!parsed) {
    throw new CheckinHttpError(400, 'INVALID_KEY', 'Invalid record key. Expected res:<id> or sub:<id>.');
  }

  const actorRole = options.actorRole ?? 'owner';
  const isOwner = actorRole === 'owner';
  const todayJst = todayJstDate(options.nowMs ?? Date.now());

  const loadGuestsForSubmission = (subId: number): HostCheckinGuest[] => {
    const gRows = db
      .prepare(
        `SELECT id, guest_index, residency, nationality,
                full_name_enc, address_enc, contact_enc, passport_no_enc,
                passport_r2_key, passport_mime, passport_size_bytes
         FROM checkin_guests
         WHERE submission_id = ?
         ORDER BY guest_index ASC`
      )
      .all(subId) as Array<{
      id: number;
      guest_index: number;
      residency: 'jp_resident' | 'non_resident';
      nationality: string;
      full_name_enc: string;
      address_enc: string;
      contact_enc: string;
      passport_no_enc: string | null;
      passport_r2_key: string | null;
      passport_mime: string | null;
      passport_size_bytes: number | null;
    }>;

    return gRows.map((g) => ({
      id: g.id,
      guestIndex: g.guest_index,
      residency: g.residency,
      nationality: g.nationality,
      fullName: safeDecryptRegisterPii(g.full_name_enc),
      address: safeDecryptRegisterPii(g.address_enc),
      contact: safeDecryptRegisterPii(g.contact_enc),
      passportNo: g.passport_no_enc ? safeDecryptRegisterPii(g.passport_no_enc) : null,
      hasPassportFile: Boolean(g.passport_r2_key),
      passportMime: g.passport_mime,
      passportSizeBytes: g.passport_size_bytes,
    }));
  };

  if (parsed.type === 'res') {
    const r = db
      .prepare(
        `SELECT r.*, p.name_en AS property_name
         FROM reservations r
         JOIN properties p ON p.id = r.property_id
         WHERE r.id = ? AND r.status IN ('confirmed', 'archived')`
      )
      .get(parsed.id) as
      | {
          id: number;
          property_id: number;
          property_name: string;
          beds24_ref: string;
          reservation_no: string;
          status: string;
          ota: string;
          checkin: string;
          checkout: string;
          nights: number;
          guest_first: string;
          guest_last: string;
          guest_lang: string;
          adults: number;
          children: number;
          infants: number;
          act_ttl: number | null;
          phone: string | null;
          email: string | null;
          country: string | null;
          payout: number | null;
          subtotal: number | null;
          cleaning_fee: number | null;
          commission: number | null;
          mgmt_fee: number | null;
          margin: number | null;
          act_clean: number | null;
          clean_status: string;
          manual_notes: string;
          act_note: string | null;
          reminder_at_jst: string | null;
          reminder_sent_at: string | null;
        }
      | undefined;

    if (!r) return null;
    assertScopeAccess(r.property_id, actorRole, options.allowedPropertyIds ?? null);

    const sub = db
      .prepare(
        `SELECT id, permit_no, version, status, reported_guest_count, submitted_at,
                verified_by, verified_at, retain_until, purged_at
         FROM checkin_submissions
         WHERE reservation_id = ? AND is_latest = 1 AND cancelled_detected_at IS NULL`
      )
      .get(r.id) as
      | {
          id: number;
          permit_no: string;
          version: number;
          status: string;
          reported_guest_count: number;
          submitted_at: string;
          verified_by: string | null;
          verified_at: string | null;
          retain_until: string;
          purged_at: string | null;
        }
      | undefined;

    const stages = db
      .prepare(
        `SELECT stage_key, state, sent_at
         FROM reservation_stages
         WHERE reservation_id = ?
         ORDER BY id ASC`
      )
      .all(r.id) as Array<{ stage_key: string; state: string; sent_at: string | null }>;

    const msgCount =
      (db.prepare(`SELECT COUNT(*) AS cnt FROM messages WHERE reservation_id = ?`).get(r.id) as { cnt: number })
        ?.cnt ?? 0;

    const cStatus = mapCheckinStatus(sub?.id, sub?.status, sub?.purged_at);
    const isPastCheckout = r.checkout < todayJst;

    let checkinBlock: RegisterRecordDetail['checkin'] = null;
    if (sub && !sub.purged_at) {
      const normalizedStatus: 'submitted' | 'verified' = sub.status === 'verified' ? 'verified' : 'submitted';
      checkinBlock = {
        submissionId: sub.id,
        version: sub.version,
        status: normalizedStatus,
        reportedGuestCount: sub.reported_guest_count,
        submittedAt: sub.submitted_at,
        verifiedBy: sub.verified_by,
        verifiedAt: sub.verified_at,
        retainUntil: sub.retain_until,
        canEdit: isOwner || (normalizedStatus !== 'verified' && !isPastCheckout),
        guests: loadGuestsForSubmission(sub.id),
      };
    }

    recordAudit(db, actorEmail, 'register_record_viewed', 'reservation', r.id, null, {
      recordKey: `res:${r.id}`,
      submissionId: sub && !sub.purged_at ? sub.id : null,
    });

    return {
      recordKey: `res:${r.id}`,
      reservationId: r.id,
      submissionId: sub && !sub.purged_at ? sub.id : null,
      propertyId: r.property_id,
      propertyName: r.property_name,
      permitNo: sub?.permit_no || '',
      reservationNo: r.reservation_no,
      beds24Ref: r.beds24_ref,
      ota: r.ota,
      reservationStatus: r.status,
      cleanStatus: r.clean_status,
      checkinDate: r.checkin,
      checkoutDate: r.checkout,
      nights: r.nights,
      guestName: `${r.guest_first || ''} ${r.guest_last || ''}`.trim() || '—',
      guestLang: r.guest_lang,
      adults: r.adults,
      children: r.children,
      infants: r.infants,
      actTtl: r.act_ttl,
      email: r.email,
      phone: r.phone,
      country: r.country,
      manualNotes: r.manual_notes || '',
      actNote: r.act_note,
      reminderAtJst: r.reminder_at_jst,
      reminderSentAt: r.reminder_sent_at,
      financials: isOwner
        ? {
            payout: r.payout,
            subtotal: r.subtotal,
            cleaningFee: r.cleaning_fee,
            commission: r.commission,
            mgmtFee: r.mgmt_fee,
            margin: r.margin,
            actClean: r.act_clean,
          }
        : null,
      stages: stages.map((st) => ({
        stageKey: st.stage_key,
        state: st.state,
        sentAt: st.sent_at,
      })),
      messageCount: msgCount,
      checkinStatus: cStatus,
      canCopyCheckinLink: r.status === 'confirmed' && r.checkout >= todayJst && isCheckinCryptoConfigured(),
      checkin: checkinBlock,
    };
  }

  // Orphaned submission key ("sub:<id>")
  const s = db
    .prepare(
      `SELECT id, reservation_id, property_id, property_name, permit_no, reservation_no,
              checkin_date, checkout_date, version, status, reported_guest_count,
              submitted_at, verified_by, verified_at, retain_until
       FROM checkin_submissions
       WHERE id = ? AND is_latest = 1 AND purged_at IS NULL AND cancelled_detected_at IS NULL`
    )
    .get(parsed.id) as
    | {
        id: number;
        reservation_id: number | null;
        property_id: number | null;
        property_name: string;
        permit_no: string;
        reservation_no: string;
        checkin_date: string;
        checkout_date: string;
        version: number;
        status: string;
        reported_guest_count: number;
        submitted_at: string;
        verified_by: string | null;
        verified_at: string | null;
        retain_until: string;
      }
    | undefined;

  if (!s) return null;
  assertScopeAccess(s.property_id, actorRole, options.allowedPropertyIds ?? null);

  const guests = loadGuestsForSubmission(s.id);
  const normalizedStatus: 'submitted' | 'verified' = s.status === 'verified' ? 'verified' : 'submitted';
  const isPastCheckout = s.checkout_date < todayJst;
  const nights = Math.max(
    1,
    Math.round((Date.parse(`${s.checkout_date}T00:00:00Z`) - Date.parse(`${s.checkin_date}T00:00:00Z`)) / 86_400_000) || 1
  );

  recordAudit(db, actorEmail, 'register_record_viewed', 'checkin_submission', s.id, null, {
    recordKey: `sub:${s.id}`,
    submissionId: s.id,
  });

  return {
    recordKey: `sub:${s.id}`,
    reservationId: s.reservation_id,
    submissionId: s.id,
    propertyId: s.property_id,
    propertyName: s.property_name,
    permitNo: s.permit_no,
    reservationNo: s.reservation_no,
    beds24Ref: null,
    ota: null,
    reservationStatus: 'archived',
    cleanStatus: null,
    checkinDate: s.checkin_date,
    checkoutDate: s.checkout_date,
    nights,
    guestName: guests[0]?.fullName || '—',
    guestLang: null,
    adults: null,
    children: null,
    infants: null,
    actTtl: null,
    email: null,
    phone: null,
    country: null,
    manualNotes: '',
    actNote: null,
    reminderAtJst: null,
    reminderSentAt: null,
    financials: null,
    stages: [],
    messageCount: 0,
    checkinStatus: normalizedStatus,
    canCopyCheckinLink: false,
    checkin: {
      submissionId: s.id,
      version: s.version,
      status: normalizedStatus,
      reportedGuestCount: s.reported_guest_count,
      submittedAt: s.submitted_at,
      verifiedBy: s.verified_by,
      verifiedAt: s.verified_at,
      retainUntil: s.retain_until,
      canEdit: isOwner || (normalizedStatus !== 'verified' && !isPastCheckout),
      guests,
    },
  };
}

/**
 * Lazy-loads plain-text message history (max 500) for a reservation inside the Register detail modal.
 * Logs zero-PII register_messages_viewed in audit_log.
 */
export function getRegisterRecordMessages(
  db: DatabaseSync,
  reservationId: number,
  actorEmail: string,
  options: {
    actorRole?: 'owner' | 'manager' | 'cleaner';
    allowedPropertyIds?: number[] | null;
  } = {}
): RegisterMessageItem[] | null {
  const actorRole = options.actorRole ?? 'owner';
  if (actorRole === 'cleaner') {
    throw new CheckinHttpError(403, 'FORBIDDEN', 'Forbidden');
  }

  const r = db
    .prepare(`SELECT id, property_id FROM reservations WHERE id = ? AND status IN ('confirmed', 'archived')`)
    .get(reservationId) as { id: number; property_id: number } | undefined;
  if (!r) return null;

  assertScopeAccess(r.property_id, actorRole, options.allowedPropertyIds ?? null);

  const rows = db
    .prepare(
      `SELECT id, direction, source, sent_at, body_original, body_en, body_ja
       FROM messages
       WHERE reservation_id = ?
       ORDER BY sent_at ASC, id ASC
       LIMIT 500`
    )
    .all(reservationId) as Array<{
    id: number;
    direction: 'guest' | 'host';
    source: string;
    sent_at: string;
    body_original: string;
    body_en: string | null;
    body_ja: string | null;
  }>;

  recordAudit(db, actorEmail, 'register_messages_viewed', 'reservation', reservationId, null, {
    messageCount: rows.length,
  });

  return rows.map((m) => ({
    id: m.id,
    direction: m.direction,
    source: m.source,
    sentAt: m.sent_at,
    bodyOriginal: m.body_original,
    bodyEn: m.body_en,
    bodyJa: m.body_ja,
  }));
}
