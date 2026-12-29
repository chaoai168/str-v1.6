import type { DatabaseSync } from 'node:sqlite';
import {
  STAGE_KEYS,
  TEMPLATE_KEYS,
  type MessageLang,
  type PropertyRecord,
  type ReservationStageRecord,
  type StageKey,
  type TemplateKey,
} from '../types';
import {
  buildReservationTemplateVars,
  computeTemplateHash,
  renderTemplateBody,
  resolveEffectiveTemplate,
} from './templates';
import { getPropertyMessageDefault, readSettings } from './settings';

export interface StageRule {
  key: TemplateKey;
  stageKey: StageKey;
  mode: 'auto' | 'manual';
  anchor: 'booked' | 'checkin' | 'checkout';
  offsetMin?: number;
  offsetDays?: number;
  at?: string;
  needs?: TemplateKey;
  stopIf?: TemplateKey;
  ota: '*' | 'ABB' | 'BKG';
  minNights: number;
}

/** Exact verified schedule rules (all times JST). */
export const STAGE_RULES: StageRule[] = [
  { key: 'R_Cfm', stageKey: 'R_Cfm', mode: 'auto', anchor: 'booked', offsetMin: 10, ota: '*', minNights: 0 },
  { key: 'ID_Chk', stageKey: 'ID_Chk', mode: 'auto', anchor: 'checkin', offsetDays: -12, at: '15:00', ota: '*', minNights: 0 },
  { key: 'ID_Remind', stageKey: 'ID_Remind', mode: 'auto', anchor: 'checkin', offsetDays: -7, at: '15:00', stopIf: 'ID_Ok', ota: '*', minNights: 0 },
  { key: 'ID_Ok', stageKey: 'ID_Ok', mode: 'manual', anchor: 'checkin', offsetDays: -7, at: '15:00', ota: '*', minNights: 0 },
  { key: 'Chk_In', stageKey: 'Chk_In', mode: 'auto', anchor: 'checkin', offsetDays: -1, at: '21:00', needs: 'ID_Ok', ota: '*', minNights: 0 },
  { key: 'Arr_Chk', stageKey: 'Arr_Chk', mode: 'auto', anchor: 'checkin', offsetDays: 0, at: '18:00', needs: 'Chk_In', ota: '*', minNights: 0 },
  { key: 'Mid_Stay', stageKey: 'Mid_Stay', mode: 'manual', anchor: 'checkin', offsetDays: 1, at: '12:00', ota: '*', minNights: 3 },
  { key: 'Chk_Out', stageKey: 'Chk_Out', mode: 'auto', anchor: 'checkout', offsetDays: -1, at: '21:00', needs: 'Chk_In', ota: '*', minNights: 0 },
  { key: 'Review_ABB', stageKey: 'Review', mode: 'manual', anchor: 'checkout', offsetDays: 0, at: '12:00', ota: 'ABB', minNights: 0 },
  { key: 'Review_BKG', stageKey: 'Review', mode: 'auto', anchor: 'checkout', offsetDays: 0, at: '13:00', needs: 'Chk_Out', ota: 'BKG', minNights: 0 },
];

export const AUTO_LOOKAHEAD_HOURS = 72;
export const MANUAL_LOOKAHEAD_HOURS = 168;
export const AMBER_DUE_HOURS = 12;

export function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

/** Converts YYYY-MM-DD + HH:mm in JST (+09:00) to UTC ISO string. */
export function jstToIso(ymd: string, hhmm: string): string {
  return new Date(`${ymd}T${hhmm}:00+09:00`).toISOString();
}

export function computeScheduledIso(
  rule: StageRule,
  booking: { checkin: string; checkout: string; received_at?: string | null; modified_at?: string | null }
): string {
  if (rule.anchor === 'booked') {
    const baseMs = Date.parse(booking.received_at || booking.modified_at || new Date().toISOString());
    return new Date((Number.isFinite(baseMs) ? baseMs : Date.now()) + (rule.offsetMin || 10) * 60_000).toISOString();
  }
  const baseDate = rule.anchor === 'checkin' ? booking.checkin : booking.checkout;
  return jstToIso(addDaysYmd(baseDate, rule.offsetDays || 0), rule.at || '15:00');
}

export interface EvaluatedStage extends ReservationStageRecord {
  template_key: TemplateKey;
  scheduled_at: string | null;
  visible: boolean;
  urgency: 'red' | 'amber' | 'normal';
}

/**
 * Evaluates exact V1.3.4 visibility, skip, dependency, 12h amber, and overdue red rules
 * for every stage of a reservation.
 */
export function evaluateStagesForReservation(
  booking: {
    ota: string;
    nights: number;
    checkin: string;
    checkout: string;
    received_at?: string | null;
    modified_at?: string | null;
    status: string;
  },
  stageRows: ReservationStageRecord[],
  nowMs = Date.now(),
  dueWarningHours = AMBER_DUE_HOURS,
  defaultSkipStages?: Partial<Record<TemplateKey, boolean>>
): EvaluatedStage[] {
  const byStage = new Map<string, ReservationStageRecord>(stageRows.map((s) => [s.stage_key, s]));
  const ota = String(booking.ota || '').toUpperCase();
  const isSent = (key: StageKey) => byStage.get(key)?.state === 'Y_Sent';
  const results: EvaluatedStage[] = [];
  const warningMs = Math.max(1, dueWarningHours) * 3600_000;

  for (const rule of STAGE_RULES) {
    if (rule.ota !== '*' && rule.ota !== ota) continue;
    if (rule.stageKey === 'Review' && rule.ota === 'ABB' && ota !== 'ABB') continue;
    if (rule.stageKey === 'Review' && rule.ota === 'BKG' && ota !== 'BKG') continue;

    const existing = byStage.get(rule.stageKey);
    let state = existing?.state || 'N_Send';

    // Per-property default Skip rule (applies cleanly to untouched N_Send stages; respects manual overrides & reversible anytime)
    const isManualOverride = Boolean(
      existing?.updated_by && !['system', 'legacy_import', 'auto-scheduler'].includes(existing.updated_by)
    );
    if (defaultSkipStages?.[rule.key] && state === 'N_Send' && !isManualOverride) {
      state = 'Skip';
    }

    // Exact V1.3.4 skip rules
    if (booking.nights < rule.minNights && state !== 'Y_Sent') {
      state = 'Skip';
    }
    if (rule.stopIf && isSent(rule.stopIf === 'ID_Ok' ? 'ID_Ok' : (rule.stopIf as StageKey)) && state !== 'Y_Sent') {
      state = 'Skip';
    }

    const scheduledIso =
      (existing as (ReservationStageRecord & { scheduled_at?: string | null }) | undefined)?.scheduled_at ||
      computeScheduledIso(rule, booking);
    const scheduledMs = Date.parse(scheduledIso);

    const isTerminal = state === 'Y_Sent' || state === 'Skip';
    const isUrgentState = ['Queued', 'Hold', 'Check', 'Failed'].includes(state);
    const isDueSoonOrOverdue = Number.isFinite(scheduledMs) && scheduledMs <= nowMs + warningMs;
    const isIdOkReadyAfterIdChk = rule.stageKey === 'ID_Ok' && isSent('ID_Chk');

    // Hide completed/skipped stages; show ID_Ok immediately once ID_Chk is sent (neutral until due window)
    const visible = !isTerminal && (isUrgentState || isDueSoonOrOverdue || isIdOkReadyAfterIdChk);

    let urgency: 'red' | 'amber' | 'normal' = 'normal';
    if (visible && Number.isFinite(scheduledMs)) {
      if (state === 'Check' || state === 'Failed' || scheduledMs < nowMs) {
        urgency = 'red';
      } else if (scheduledMs <= nowMs + warningMs) {
        urgency = 'amber';
      }
    }

    results.push({
      id: existing?.id || 0,
      reservation_id: existing?.reservation_id || 0,
      stage_key: rule.stageKey,
      template_key: rule.key,
      state,
      sent_at: existing?.sent_at || null,
      updated_at: existing?.updated_at || '',
      updated_by: existing?.updated_by || null,
      scheduled_at: scheduledIso,
      visible,
      urgency,
    });
  }

  return results;
}

/** Exact verified V1.3.4 guest language detection (`00_Config.gs:830`). */
export function resolveGuestLanguage(input: {
  langSource?: string | null;
  currentLang?: string | null;
  otaLanguage?: string | null;
  country?: string | null;
  phone?: string | null;
}): { lang: MessageLang; source: string } {
  const validLang = (v: string | null | undefined): MessageLang | null => {
    const k = String(v || '').toLowerCase();
    if (k === 'en') return 'en';
    if (k === 'ja') return 'ja';
    if (k === 'zh-tw') return 'zh-TW';
    if (k === 'zh-cn') return 'zh-CN';
    return null;
  };

  if (String(input.langSource || '').toLowerCase() === 'manual') {
    const manual = validLang(input.currentLang);
    return manual ? { lang: manual, source: 'manual' } : { lang: 'en', source: 'manual_invalid' };
  }

  const explicit = String(input.otaLanguage || '')
    .replace(/_/g, '-')
    .toLowerCase()
    .trim();
  const country = String(input.country || '')
    .toUpperCase()
    .trim();
  const phoneRegion = extractPhoneRegion(input.phone);
  const tokens = explicit.split('-');
  const chinese = tokens[0] === 'zh';
  const genericChinese = chinese || explicit === 'chi' || explicit === 'chinese';

  if (explicit.startsWith('ja') || explicit === 'jp') return { lang: 'ja', source: 'ota' };
  if (tokens.includes('hant')) return { lang: 'zh-TW', source: 'ota' };
  if (tokens.includes('hans')) return { lang: 'zh-CN', source: 'ota' };
  if (chinese && ['tw', 'hk', 'mo'].some((t) => tokens.includes(t))) return { lang: 'zh-TW', source: 'ota' };
  if (chinese && ['cn', 'sg'].some((t) => tokens.includes(t))) return { lang: 'zh-CN', source: 'ota' };
  if (genericChinese && ['TW', 'HK', 'MO'].includes(country)) return { lang: 'zh-TW', source: 'ota' };
  if (genericChinese && country === 'CN') return { lang: 'zh-CN', source: 'ota' };
  if (genericChinese && ['886', '852', '853'].includes(phoneRegion)) return { lang: 'zh-TW', source: 'phone' };
  if (genericChinese && phoneRegion === '86') return { lang: 'zh-CN', source: 'phone' };
  if (genericChinese) return { lang: 'zh-TW', source: 'ota' };
  if (explicit) return { lang: 'en', source: 'ota' };

  if (country === 'JP') return { lang: 'ja', source: 'country' };
  if (country === 'TW') return { lang: 'zh-TW', source: 'country' };
  if (country === 'CN') return { lang: 'zh-CN', source: 'country' };
  if (country === 'HK' || country === 'MO') return { lang: 'en', source: 'country' };

  if (phoneRegion === '81') return { lang: 'ja', source: 'phone' };
  if (phoneRegion === '886') return { lang: 'zh-TW', source: 'phone' };
  if (phoneRegion === '86') return { lang: 'zh-CN', source: 'phone' };
  if (phoneRegion === '852' || phoneRegion === '853') return { lang: 'en', source: 'phone' };

  return { lang: 'en', source: 'default' };
}

function extractPhoneRegion(phone: string | null | undefined): string {
  let text = String(phone || '').trim();
  if (text.startsWith('+')) text = text.slice(1);
  else if (text.startsWith('00')) text = text.slice(2);
  else if (text.startsWith('0')) return '';
  const digits = text.replace(/\D/g, '');
  for (const prefix of ['886', '853', '852', '81', '86']) {
    if (digits.startsWith(prefix)) return prefix;
  }
  return '';
}

/** Exact verified V1.3.4 Beds24 financial parser (`01_Beds24.gs:179`). */
export function parseBeds24Financials(booking: Record<string, unknown>): {
  subtotal: number | null;
  cleaning: number | null;
  commission: number | null;
  payout: number | null;
} {
  const channel = String(booking.channel || '').toLowerCase();
  const price = toNum(booking.price);
  const commission = toNum(booking.commission);
  const items = Array.isArray(booking.invoiceItems)
    ? (booking.invoiceItems as Array<Record<string, unknown>>)
    : [];

  if (channel === 'airbnb') {
    const rateDesc = String(booking.rateDescription || '');
    const subtotal = parseRateAmount(rateDesc, 'Base Price');
    const cleaning = parseRateAmount(rateDesc, 'Cleaning fee');
    const payout = parseRateAmount(rateDesc, 'Expected Payout Amount');
    const invPayout = sumChargeSubtype(items, 8);
    return {
      subtotal: subtotal ?? price,
      cleaning,
      commission,
      payout: payout ?? invPayout ?? (price !== null && commission !== null ? price - commission : price),
    };
  }

  if (channel === 'booking') {
    const subtotal = sumChargeSubtype(items, 8);
    const cleaning = sumChargeSubtype(items, 11);
    const total = (subtotal || 0) + (cleaning || 0);
    const effectiveTotal = subtotal !== null ? total : price;
    return {
      subtotal: subtotal ?? price,
      cleaning: cleaning ?? 0,
      commission,
      payout:
        effectiveTotal !== null && commission !== null ? effectiveTotal - commission : effectiveTotal,
    };
  }

  return {
    subtotal: price,
    cleaning: null,
    commission,
    payout: price !== null && commission !== null ? price - commission : price,
  };
}

function parseRateAmount(text: string, label: string): number | null {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\r?\\n)\\s*${escaped}\\s+(-?[\\d,]+(?:\\.\\d+)?)\\s+JPY(?:\\r?\\n|$)`, 'i').exec(
    text
  );
  return match ? toNum(match[1].replace(/,/g, '')) : null;
}

function sumChargeSubtype(items: Array<Record<string, unknown>>, subType: number): number | null {
  let found = false;
  let total = 0;
  for (const item of items) {
    if (String(item.type || '').toLowerCase() === 'charge' && Number(item.subType) === subType) {
      const val = toNum(item.lineTotal);
      if (val !== null) {
        found = true;
        total += val;
      }
    }
  }
  return found ? total : null;
}

function toNum(v: unknown): number | null {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Exact V1.3.4 Revenue = Subtotal + Guest Cleaning (falls back to Payout if Subtotal missing). */
export function computeReservationRevenue(
  subtotal: number | null | undefined,
  cleaningFee: number | null | undefined,
  payout?: number | null
): number | null {
  if (subtotal !== null && subtotal !== undefined && Number.isFinite(subtotal)) {
    const clean = cleaningFee !== null && cleaningFee !== undefined && Number.isFinite(cleaningFee) ? cleaningFee : 0;
    return subtotal + clean;
  }
  if (payout !== null && payout !== undefined && Number.isFinite(payout)) {
    return payout;
  }
  return null;
}

/** Exact V1.3.4 Gross Margin % = round(margin / revenue * 100). */
export function computeGrossMarginPct(
  margin: number | null | undefined,
  revenue: number | null | undefined
): number | null {
  if (
    margin === null ||
    margin === undefined ||
    !Number.isFinite(margin) ||
    revenue === null ||
    revenue === undefined ||
    !Number.isFinite(revenue) ||
    revenue <= 0
  ) {
    return null;
  }
  return Math.round((margin / revenue) * 100);
}

/**
 * Re-renders any untouched staged template drafts on this reservation
 * whenever First/Last name, Act_TTL, or Guest Language changes.
 */
export function reRenderStagedDrafts(db: DatabaseSync, reservationId: number, actorEmail: string): number {
  const res = db
    .prepare(
      `SELECT r.*, p.id AS prop_id FROM reservations r JOIN properties p ON p.id = r.property_id WHERE r.id = ?`
    )
    .get(reservationId) as
    | {
        id: number;
        prop_id: number;
        status: string;
        guest_first: string;
        guest_last: string;
        guest_lang: MessageLang;
        checkin: string;
        checkout: string;
        nights: number;
        reservation_no: string;
        ota: string;
        adults: number;
        children: number;
        act_ttl: number | null;
      }
    | undefined;
  if (!res) return 0;

  const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(res.prop_id) as unknown as PropertyRecord;
  const staged = db
    .prepare(
      `SELECT * FROM drafts
       WHERE reservation_id = ? AND state = 'draft' AND origin = 'template' AND template_key IS NOT NULL`
    )
    .all(reservationId) as Array<{ id: number; template_key: string }>;

  let updated = 0;
  const now = new Date().toISOString();
  for (const d of staged) {
    if (!TEMPLATE_KEYS.includes(d.template_key as TemplateKey)) continue;
    const resolved = resolveEffectiveTemplate(db, prop.id, d.template_key as TemplateKey, res.guest_lang);
    if (!resolved) continue;

    const vars = buildReservationTemplateVars(
      prop,
      {
        id: res.id,
        status: res.status,
        guest_first: res.guest_first,
        guest_last: res.guest_last,
        checkin: res.checkin,
        checkout: res.checkout,
        nights: res.nights,
        reservation_no: res.reservation_no,
        ota: res.ota,
        adults: res.act_ttl ?? res.adults,
        children: res.act_ttl ? 0 : res.children,
      },
      res.guest_lang,
      { db }
    );
    const { rendered } = renderTemplateBody(resolved.template.body, vars);
    db.prepare(
      `UPDATE drafts SET language = ?, body = ?, template_hash = ?, updated_by = ?, updated_at = ? WHERE id = ?`
    ).run(res.guest_lang, rendered, computeTemplateHash(rendered), actorEmail, now, d.id);
    updated++;
  }
  return updated;
}

/**
 * Re-renders all pending staged template drafts (`state = 'draft' AND origin = 'template'`)
 * affected by a template edit, branch removal, or property variable update.
 * Never overwrites manually edited (`origin = 'manual'`) or AI (`origin = 'ai'`) drafts.
 */
export function reRenderStagedDraftsForScope(
  db: DatabaseSync,
  scope: {
    propertyId?: number | null;
    templateKey?: TemplateKey;
    language?: MessageLang | 'all';
  },
  actorEmail: string
): number {
  const where: string[] = [
    `d.state = 'draft'`,
    `d.origin = 'template'`,
    `d.template_key IS NOT NULL`,
  ];
  const params: Array<string | number> = [];

  if (typeof scope.propertyId === 'number') {
    where.push(`r.property_id = ?`);
    params.push(scope.propertyId);
  }
  if (scope.templateKey) {
    where.push(`d.template_key = ?`);
    params.push(scope.templateKey);
  }
  if (scope.language && scope.language !== 'all') {
    where.push(`r.guest_lang = ?`);
    params.push(scope.language);
  }

  const rows = db
    .prepare(
      `SELECT DISTINCT r.id
       FROM drafts d
       JOIN reservations r ON r.id = d.reservation_id
       WHERE ${where.join(' AND ')}`
    )
    .all(...params) as Array<{ id: number }>;

  let updated = 0;
  for (const row of rows) {
    updated += reRenderStagedDrafts(db, row.id, actorEmail);
  }
  return updated;
}

export function applyStageDependencyRules(
  db: DatabaseSync,
  reservationId: number,
  changedStage: StageKey,
  newState: string,
  actorEmail: string
): void {
  const now = new Date().toISOString();
  // When ID_Ok becomes Y_Sent, auto-skip pending ID_Remind
  if (changedStage === 'ID_Ok' && newState === 'Y_Sent') {
    db.prepare(
      `UPDATE reservation_stages
       SET state = 'Skip', updated_at = ?, updated_by = ?
       WHERE reservation_id = ? AND stage_key = 'ID_Remind' AND state != 'Y_Sent'`
    ).run(now, actorEmail, reservationId);
  }
}

function normalizeCheckoutTime(raw: string | null | undefined): string {
  const s = String(raw || '').trim().slice(0, 5);
  return /^\d{2}:\d{2}$/.test(s) ? s : '10:00';
}

/**
 * Archives a single confirmed reservation immediately when ALL 3 conditions hold:
 * 1. Current JST time is at or past checkout date + property checkout_time (default 10:00 JST)
 * 2. Cleaning is Done or Skip
 * 3. Every applicable staged message is completed (Y_Sent or Skip)
 */
export function cleanArchiveCheck(db: DatabaseSync, reservationId: number, nowMs = Date.now()): boolean {
  const row = db
    .prepare(
      `SELECT r.id, r.status, r.ota, r.nights, r.checkin, r.checkout, r.received_at, r.modified_at, r.clean_status,
              p.code AS property_code, p.checkout_time
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.id = ?`
    )
    .get(reservationId) as
    | {
        id: number;
        status: string;
        ota: string;
        nights: number;
        checkin: string;
        checkout: string;
        received_at: string | null;
        modified_at: string | null;
        clean_status: string;
        property_code: string;
        checkout_time: string | null;
      }
    | undefined;
  if (!row || row.status !== 'confirmed') return false;
  if (row.clean_status !== 'Done' && row.clean_status !== 'Skip') return false;

  const checkoutMs = Date.parse(jstToIso(row.checkout, normalizeCheckoutTime(row.checkout_time)));
  if (!Number.isFinite(checkoutMs) || nowMs < checkoutMs) return false;

  const stageRows = db
    .prepare('SELECT * FROM reservation_stages WHERE reservation_id = ? ORDER BY id ASC')
    .all(reservationId) as unknown as ReservationStageRecord[];
  const defaultSkip = getPropertyMessageDefault(readSettings(db), row.property_code).skipStages;
  const evaluated = evaluateStagesForReservation(row, stageRows, nowMs, AMBER_DUE_HOURS, defaultSkip);
  const allStagesComplete = evaluated.every((s) => s.state === 'Y_Sent' || s.state === 'Skip');
  if (!allStagesComplete) return false;

  db.prepare(`UPDATE reservations SET status = 'archived', modified_at = ? WHERE id = ?`).run(
    new Date(nowMs).toISOString(),
    reservationId
  );
  return true;
}

/**
 * Scans all confirmed reservations whose checkout date is today or earlier (JST)
 * with clean_status Done/Skip and archives every one meeting all 3 conditions.
 */
export function autoArchiveCompletedReservations(db: DatabaseSync, nowMs = Date.now()): number {
  const todayJst = new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10);
  const candidates = db
    .prepare(
      `SELECT id FROM reservations
       WHERE status = 'confirmed'
         AND clean_status IN ('Done', 'Skip')
         AND checkout <= ?`
    )
    .all(todayJst) as Array<{ id: number }>;

  let archivedCount = 0;
  for (const c of candidates) {
    if (cleanArchiveCheck(db, c.id, nowMs)) archivedCount++;
  }
  return archivedCount;
}

export function stageKeysOrder(): readonly StageKey[] {
  return STAGE_KEYS;
}

/**
 * Auto-retires enquiries with no pending guest reply and no message/activity
 * for longer than `enq_retire_hours` (default 168h = 7d, matching legacy enq_stale_days=7).
 */
export function retireStaleEnquiries(db: DatabaseSync, nowMs = Date.now()): number {
  const retireHours = Math.max(12, readSettings(db).enq_retire_hours || 168);
  const cutoffMs = nowMs - retireHours * 3600_000;
  const nowIso = new Date(nowMs).toISOString();

  const rows = db
    .prepare(
      `SELECT r.id, r.needs_reply, r.reply_not_required, r.received_at, r.modified_at,
              (SELECT MAX(sent_at) FROM messages m WHERE m.reservation_id = r.id) AS last_msg
       FROM reservations r
       WHERE r.status = 'enquiry' AND r.retired_at IS NULL`
    )
    .all() as Array<{
    id: number;
    needs_reply: number;
    reply_not_required: number;
    received_at: string | null;
    modified_at: string | null;
    last_msg: string | null;
  }>;

  const retireStmt = db.prepare(`UPDATE reservations SET retired_at = ?, modified_at = ? WHERE id = ?`);
  let count = 0;
  for (const r of rows) {
    // Keep visible if an unanswered guest reply is still pending
    if (r.needs_reply === 1 && r.reply_not_required === 0) continue;
    const ts = Date.parse(r.last_msg || r.modified_at || r.received_at || '');
    if (Number.isFinite(ts) && ts < cutoffMs) {
      retireStmt.run(nowIso, nowIso, r.id);
      count++;
    }
  }
  return count;
}
