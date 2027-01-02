import type { DatabaseSync } from 'node:sqlite';
import { getDb, recordAudit } from '../db';
import {
  STAGE_KEYS,
  type CleanStatus,
  type DraftOrigin,
  type DraftRecord,
  type JobRecord,
  type MessageLang,
  type MessageRecord,
  type PropertyRecord,
  type ReservationStageRecord,
  type ReservationSummary,
  type StageKey,
  type StageState,
  type UserSessionInfo,
} from '../types';
import { assertPropertyAccess } from './auth';
import { dispatchGuestMessage, verifyUncertainMessageDelivery } from './beds24';
import { emitAppEvent } from './events';
import {
  completeJob,
  createJob,
  findJobByIdempotencyKey,
  getActiveAiDraftJobForReservation,
  listActiveAiDraftStatuses,
  markJobRunning,
  runSerializedForReservation,
} from './jobs';
import { maybeCreateKbProposalFromHostReply } from './kb';
import { scheduleInstantMirrorUpdate } from './mirror';
import { maybeSyncPier6ResLookup } from './pier6-lookup';
import { getPropertyMessageDefault, readSettings } from './settings';
import {
  applyStageDependencyRules,
  autoArchiveCompletedReservations,
  cleanArchiveCheck,
  evaluateStagesForReservation,
  reRenderStagedDrafts,
  retireStaleEnquiries,
} from './staging';
import { buildReservationTemplateVars, computeTemplateHash, renderTemplateBody, resolveEffectiveTemplate } from './templates';

function todayJstDate(): string {
  const now = new Date();
  const jst = new Date(now.getTime() + 9 * 3600_000);
  return jst.toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
}

export function listReservationsForUser(
  db: DatabaseSync,
  user: UserSessionInfo,
  search = ''
): ReservationSummary[] {
  if (user.role !== 'owner' && !user.allowedPropertyIds.length) {
    return [];
  }

  // Ensure stale enquiries are retired and completed checkouts are immediately archived
  retireStaleEnquiries(db);
  autoArchiveCompletedReservations(db);

  const where: string[] = [`(r.status = 'confirmed' OR (r.status = 'enquiry' AND r.retired_at IS NULL))`];
  const params: Array<string | number> = [];

  if (user.role !== 'owner') {
    const ph = user.allowedPropertyIds.map(() => '?').join(',');
    where.push(`r.property_id IN (${ph})`);
    params.push(...user.allowedPropertyIds);
  }

  const q = search.trim().toLowerCase();
  if (q) {
    const like = `%${q}%`;
    where.push(
      `(lower(r.guest_first || ' ' || r.guest_last) LIKE ? OR lower(p.code) LIKE ? OR lower(p.name_en) LIKE ? OR lower(p.name_ja) LIKE ? OR lower(r.reservation_no) LIKE ?)`
    );
    params.push(like, like, like, like, like);
  }

  const rows = db
    .prepare(
      `SELECT
         r.id, r.beds24_ref, r.reservation_no, r.property_id,
         p.code AS property_code, p.name_en AS property_name_en, p.name_ja AS property_name_ja, p.region,
         r.status, r.ota, r.checkin, r.checkout, r.nights,
         r.guest_first, r.guest_last, r.guest_lang, r.adults, r.children, r.infants, r.act_ttl,
         r.payout, r.clean_status, r.reply_not_required, r.needs_reply, r.manual_notes,
         r.received_at, r.modified_at,
         (SELECT sent_at FROM messages m WHERE m.reservation_id = r.id ORDER BY m.sent_at DESC LIMIT 1) AS last_message_at,
         (SELECT substr(body_original, 1, 90) FROM messages m WHERE m.reservation_id = r.id ORDER BY m.sent_at DESC LIMIT 1) AS last_message_preview,
         (SELECT stage_key FROM reservation_stages s WHERE s.reservation_id = r.id AND s.state IN ('Draft', 'Queued', 'Check', 'Failed') ORDER BY s.id ASC LIMIT 1) AS due_stage
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE ${where.join(' AND ')}
       ORDER BY r.checkin ASC, r.id ASC`
    )
    .all(...params) as Array<
    Omit<ReservationSummary, 'urgency_group' | 'urgency_badge'> & {
      received_at?: string | null;
      modified_at?: string | null;
      act_ttl?: number | null;
    }
  >;

  const stagesByRes = new Map<number, ReservationStageRecord[]>();
  const resIds = rows.map((r) => r.id);
  for (let i = 0; i < resIds.length; i += 500) {
    const chunk = resIds.slice(i, i + 500);
    const ph = chunk.map(() => '?').join(',');
    const chunkStages = db
      .prepare(`SELECT * FROM reservation_stages WHERE reservation_id IN (${ph}) ORDER BY reservation_id, id ASC`)
      .all(...chunk) as unknown as ReservationStageRecord[];
    for (const s of chunkStages) {
      const arr = stagesByRes.get(s.reservation_id) || [];
      arr.push(s);
      stagesByRes.set(s.reservation_id, arr);
    }
  }

  const today = todayJstDate();
  const nowMs = Date.now();
  const settings = readSettings(db);
  const dueWarningHours = settings.due_warning_hours;
  const aiStatusByRes = listActiveAiDraftStatuses(db, nowMs);

  const enriched: ReservationSummary[] = rows.map((row) => {
    const daysToCheckin = daysBetween(today, row.checkin);
    const daysToCheckout = daysBetween(today, row.checkout);
    const defaultSkip = getPropertyMessageDefault(settings, row.property_code).skipStages;
    const evaluated =
      row.status === 'enquiry'
        ? []
        : evaluateStagesForReservation(row, stagesByRes.get(row.id) || [], nowMs, dueWarningHours, defaultSkip);

    const overdueStage = evaluated.find((s) => s.visible && s.urgency === 'red');
    const dueStage = evaluated.find((s) => s.visible && s.urgency === 'amber');

    // Clean deadline = 15:00 JST on checkout day (archive_at)
    const cleanDeadlineMs = Date.parse(`${row.checkout}T15:00:00+09:00`);
    const cleanPending = row.status === 'confirmed' && !['Skip', 'Done'].includes(row.clean_status);
    const cleanOverdue = cleanPending && Number.isFinite(cleanDeadlineMs) && cleanDeadlineMs < nowMs;
    const cleanDueSoon =
      cleanPending &&
      Number.isFinite(cleanDeadlineMs) &&
      cleanDeadlineMs >= nowMs &&
      cleanDeadlineMs <= nowMs + dueWarningHours * 3600_000;

    let urgency_group: ReservationSummary['urgency_group'] = 'upcoming';
    let urgency_badge = daysToCheckin === 0 ? 'Arriving today' : `In ${daysToCheckin} days`;

    if (row.status === 'enquiry') {
      urgency_group = row.needs_reply === 1 && row.reply_not_required === 0 ? 'action' : 'enquiry';
      urgency_badge = row.needs_reply === 1 && row.reply_not_required === 0 ? 'Waiting for reply' : 'Enquiry';
    } else if (row.needs_reply === 1 && row.reply_not_required === 0) {
      urgency_group = 'action';
      urgency_badge = 'Waiting for reply';
    } else if (overdueStage) {
      urgency_group = 'action';
      urgency_badge = `${overdueStage.stage_key.replace('_', ' ')} overdue`;
    } else if (cleanOverdue) {
      urgency_group = 'action';
      urgency_badge = 'Clean overdue';
    } else if (dueStage) {
      urgency_group = 'action';
      urgency_badge = `${dueStage.stage_key.replace('_', ' ')} due`;
    } else if (cleanDueSoon) {
      urgency_group = 'action';
      urgency_badge = 'Clean due';
    } else if (daysToCheckin <= 0 && daysToCheckout > 0) {
      urgency_group = 'staying';
      urgency_badge = 'Staying';
    } else if (daysToCheckout <= 0) {
      urgency_group = 'checked_out';
      urgency_badge = 'Checked out';
    }

    return {
      ...row,
      due_stage: (overdueStage?.stage_key || dueStage?.stage_key || row.due_stage) as StageKey | null,
      urgency_group,
      urgency_badge,
      ai_draft_status: aiStatusByRes.get(row.id) ?? null,
    };
  });

  const groupRank: Record<ReservationSummary['urgency_group'], number> = {
    action: 0,
    staying: 1,
    upcoming: 2,
    enquiry: 3,
    checked_out: 4,
  };

  enriched.sort((a, b) => {
    const gr = groupRank[a.urgency_group] - groupRank[b.urgency_group];
    if (gr !== 0) return gr;
    // Within ACTION NEEDED, pop "Waiting for reply" to the very top (newest guest message first)
    const aWaiting = a.needs_reply === 1 && a.reply_not_required === 0 ? 0 : 1;
    const bWaiting = b.needs_reply === 1 && b.reply_not_required === 0 ? 0 : 1;
    if (aWaiting !== bWaiting) return aWaiting - bWaiting;
    if (aWaiting === 0 && a.last_message_at !== b.last_message_at) {
      return String(b.last_message_at || '').localeCompare(String(a.last_message_at || ''));
    }
    if (a.checkin !== b.checkin) return a.checkin.localeCompare(b.checkin);
    return a.id - b.id;
  });

  return enriched;
}

export function getReservationDetail(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number
) {
  const row = db
    .prepare(
      `SELECT r.*, p.code AS property_code, p.name_en AS property_name_en, p.name_ja AS property_name_ja,
              p.region, p.checkin_time, p.checkout_time, p.variables_json
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.id = ?`
    )
    .get(reservationId) as
    | (ReservationSummary & {
        checkin_time: string;
        checkout_time: string;
        variables_json: string;
        phone: string | null;
        email: string | null;
        country: string | null;
        subtotal: number | null;
        cleaning_fee: number | null;
        commission: number | null;
        mgmt_fee: number | null;
        margin: number | null;
        reminder_at_jst: string | null;
        reminder_sent_at: string | null;
        reminder_error: string | null;
      })
    | undefined;

  if (!row) return null;
  assertPropertyAccess(user, row.property_id);

  const stagesRaw = db
    .prepare('SELECT * FROM reservation_stages WHERE reservation_id = ? ORDER BY id ASC')
    .all(reservationId) as unknown as ReservationStageRecord[];

  const settings = readSettings(db);
  const dueWarningHours = settings.due_warning_hours;
  const defaultSkip = getPropertyMessageDefault(settings, row.property_code).skipStages;
  const stages = evaluateStagesForReservation(
    row as unknown as {
      ota: string;
      nights: number;
      checkin: string;
      checkout: string;
      received_at?: string | null;
      modified_at?: string | null;
      status: string;
    },
    stagesRaw,
    Date.now(),
    dueWarningHours,
    defaultSkip
  );

  const messages = db
    .prepare('SELECT * FROM messages WHERE reservation_id = ? ORDER BY sent_at ASC, id ASC')
    .all(reservationId) as unknown as MessageRecord[];

  const activeDraft = db
    .prepare(
      `SELECT * FROM drafts
       WHERE reservation_id = ?
         AND state IN ('draft', 'sending', 'check', 'failed')
         AND COALESCE(template_key, '') != 'AI_Instr'
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(reservationId) as DraftRecord | undefined;

  const resInstr = db
    .prepare(
      `SELECT body FROM drafts
       WHERE reservation_id = ? AND template_key = 'AI_Instr'
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(reservationId) as { body: string } | undefined;

  // Strictly per-reservation only — NEVER fall back to another guest's AI_Instr!
  const lastAiInstruction = resInstr?.body ?? null;

  // Preserve the latest AI-generated draft for THIS reservation even after manual saves or sends
  const lastAiDraftRow = db
    .prepare(
      `SELECT body, updated_at FROM drafts
       WHERE reservation_id = ?
         AND (template_key = 'AI_Draft' OR origin = 'ai')
       ORDER BY updated_at DESC, id DESC LIMIT 1`
    )
    .get(reservationId) as { body: string; updated_at: string } | undefined;

  const uncertainDraft = db
    .prepare(
      `SELECT id, template_key, error_detail, updated_at FROM drafts
       WHERE reservation_id = ? AND state IN ('check', 'sending')
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(reservationId) as
    | { id: number; template_key: string | null; error_detail: string | null; updated_at: string }
    | undefined;

  const activeAiJob = getActiveAiDraftJobForReservation(db, reservationId);

  return {
    reservation: row,
    stages,
    messages,
    activeDraft: activeDraft ?? null,
    lastAiDraft: lastAiDraftRow ? { body: lastAiDraftRow.body, updated_at: lastAiDraftRow.updated_at } : null,
    lastAiInstruction,
    activeAiJob,
    uncertainSendLock: uncertainDraft
      ? {
          draftId: uncertainDraft.id,
          templateKey: uncertainDraft.template_key,
          errorDetail: uncertainDraft.error_detail,
          updatedAt: uncertainDraft.updated_at,
        }
      : null,
  };
}

function loadOwnedReservation(db: DatabaseSync, user: UserSessionInfo, reservationId: number) {
  const row = db
    .prepare(
      `SELECT r.*, p.code AS property_code, p.name_en AS property_name_en, p.name_ja AS property_name_ja,
              p.region, p.checkin_time, p.checkout_time, p.variables_json
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.id = ?`
    )
    .get(reservationId) as
    | (Record<string, unknown> & {
        id: number;
        beds24_ref: string;
        reservation_no: string;
        property_id: number;
        property_code: string;
        property_name_en: string;
        property_name_ja: string;
        region: string;
        checkin_time: string;
        checkout_time: string;
        variables_json: string;
        guest_first: string;
        guest_last: string;
        guest_lang: MessageLang;
        checkin: string;
        checkout: string;
        nights: number;
        ota: string;
        adults: number;
        children: number;
        clean_status: CleanStatus;
        reply_not_required: number;
        needs_reply: number;
        manual_notes: string;
      })
    | undefined;

  if (!row) return null;
  assertPropertyAccess(user, row.property_id);
  return row;
}

export function renderReservationTemplate(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  templateKey: string,
  language: MessageLang
) {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) return null;

  const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(res.property_id) as unknown as PropertyRecord;
  const resolved = resolveEffectiveTemplate(db, prop.id, templateKey as never, language);
  if (!resolved) return null;

  const vars = buildReservationTemplateVars(
    prop,
    {
      id: res.id,
      status: String(res.status || ''),
      guest_first: res.guest_first,
      guest_last: res.guest_last,
      checkin: res.checkin,
      checkout: res.checkout,
      nights: res.nights,
      reservation_no: res.reservation_no,
      ota: res.ota,
      adults: (res as { act_ttl?: number | null }).act_ttl ?? res.adults,
      children: (res as { act_ttl?: number | null }).act_ttl ? 0 : res.children + ((res as { infants?: number | null }).infants || 0),
    },
    language,
    { db }
  );

  const { rendered, unresolved } = renderTemplateBody(resolved.template.body, vars);
  return {
    rendered,
    unresolved,
    templateHash: computeTemplateHash(rendered),
    isPropertyOverride: resolved.isOverride,
    fallbackLang: resolved.fallbackLang,
    language: resolved.template.language,
  };
}

function normalizeDraftOrigin(origin: string | null | undefined): DraftOrigin {
  if (origin === 'template') return 'template';
  if (origin === 'ai' || origin === 'ai_draft') return 'ai';
  return 'manual';
}

/**
 * Synchronous <50ms SQLite save — keeps origin & template_hash cleanly separate from body.
 */
export function saveReservationDraft(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  input: {
    templateKey?: string | null;
    origin?: DraftOrigin;
    templateHash?: string | null;
    language: MessageLang;
    body: string;
    bodyJa?: string | null;
  }
): DraftRecord {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');

  const now = new Date().toISOString();
  const isAiInstr = input.templateKey === 'AI_Instr';
  const isAiDraft = input.templateKey === 'AI_Draft';
  const existing = (
    isAiInstr
      ? db
          .prepare(
            `SELECT * FROM drafts
             WHERE reservation_id = ? AND template_key = 'AI_Instr'
             ORDER BY updated_at DESC LIMIT 1`
          )
          .get(reservationId)
      : isAiDraft
        ? db
            .prepare(
              `SELECT * FROM drafts
               WHERE reservation_id = ? AND template_key = 'AI_Draft'
               ORDER BY updated_at DESC LIMIT 1`
            )
            .get(reservationId)
        : db
            .prepare(
              `SELECT * FROM drafts
               WHERE reservation_id = ?
                 AND state IN ('draft', 'failed')
                 AND COALESCE(template_key, '') NOT IN ('AI_Instr', 'AI_Draft')
               ORDER BY updated_at DESC LIMIT 1`
            )
            .get(reservationId)
  ) as DraftRecord | undefined;

  // Determine true origin cleanly: never conflate edited text with raw template text
  const normalizedBodyHash = computeTemplateHash(input.body);
  let effectiveOrigin: DraftOrigin = normalizeDraftOrigin(input.origin);
  if (effectiveOrigin === 'template' && input.templateHash && input.templateHash !== normalizedBodyHash) {
    effectiveOrigin = 'manual';
  }

  let draftId: number;
  if (existing) {
    db.prepare(
      `UPDATE drafts
       SET template_key = ?, origin = ?, template_hash = ?, language = ?, body = ?, body_ja = ?,
           state = 'draft', error_detail = NULL, updated_by = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      input.templateKey ?? null,
      effectiveOrigin,
      input.templateHash ?? null,
      input.language,
      input.body,
      input.bodyJa ?? null,
      user.email,
      now,
      existing.id
    );
    draftId = existing.id;
  } else {
    const ins = db
      .prepare(
        `INSERT INTO drafts (reservation_id, template_key, origin, template_hash, language, body, body_ja, state, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`
      )
      .run(
        reservationId,
        input.templateKey ?? null,
        effectiveOrigin,
        input.templateHash ?? null,
        input.language,
        input.body,
        input.bodyJa ?? null,
        user.email,
        now
      );
    draftId = Number(ins.lastInsertRowid);
  }

  const saved = db.prepare('SELECT * FROM drafts WHERE id = ?').get(draftId) as unknown as DraftRecord;
  recordAudit(db, user.email, 'save_draft', 'draft', draftId, existing ?? null, {
    reservationId,
    origin: saved.origin,
    templateKey: saved.template_key,
  });
  emitAppEvent({ type: 'reservation_updated', reservationId, propertyId: res.property_id });
  scheduleInstantMirrorUpdate(db);
  return saved;
}

export function setReplyNotRequired(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  active: boolean
): { reservationId: number; replyNotRequired: boolean } {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');

  db.prepare(
    `UPDATE reservations
     SET reply_not_required = ?,
         needs_reply = CASE WHEN ? = 1 THEN 0 ELSE needs_reply END,
         modified_at = ?
     WHERE id = ?`
  ).run(active ? 1 : 0, active ? 1 : 0, new Date().toISOString(), reservationId);

  recordAudit(
    db,
    user.email,
    'set_reply_not_required',
    'reservation',
    reservationId,
    { reply_not_required: res.reply_not_required },
    { reply_not_required: active ? 1 : 0 }
  );
  emitAppEvent({ type: 'reservation_updated', reservationId, propertyId: res.property_id });
  scheduleInstantMirrorUpdate(db);
  return { reservationId, replyNotRequired: active };
}

export function retireEnquiry(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number
): { reservationId: number; retiredAt: string } {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE reservations
     SET retired_at = ?, needs_reply = 0, reply_not_required = 1, modified_at = ?
     WHERE id = ?`
  ).run(now, now, reservationId);
  recordAudit(db, user.email, 'retire_enquiry', 'reservation', reservationId, null, { retired_at: now });
  emitAppEvent({ type: 'reservation_updated', reservationId, propertyId: res.property_id });
  scheduleInstantMirrorUpdate(db);
  return { reservationId, retiredAt: now };
}

export function setCleanStatus(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  cleanStatus: CleanStatus
): { reservationId: number; cleanStatus: CleanStatus; archived: boolean } {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');

  db.prepare(`UPDATE reservations SET clean_status = ?, modified_at = ? WHERE id = ?`).run(
    cleanStatus,
    new Date().toISOString(),
    reservationId
  );

  const archived = cleanArchiveCheck(db, reservationId);

  recordAudit(
    db,
    user.email,
    'set_clean_status',
    'reservation',
    reservationId,
    { clean_status: res.clean_status },
    { clean_status: cleanStatus, archived }
  );
  emitAppEvent({ type: 'reservation_updated', reservationId, propertyId: res.property_id });
  scheduleInstantMirrorUpdate(db);
  return { reservationId, cleanStatus, archived };
}

export function updateStageState(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  stageKey: StageKey,
  state: StageState
): ReservationStageRecord {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');
  if (!STAGE_KEYS.includes(stageKey)) throw new Error('Invalid stage key');

  const now = new Date().toISOString();
  const sentAt = state === 'Y_Sent' ? now : null;

  db.prepare(
    `INSERT INTO reservation_stages (reservation_id, stage_key, state, sent_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(reservation_id, stage_key) DO UPDATE SET
       state = excluded.state,
       sent_at = COALESCE(excluded.sent_at, reservation_stages.sent_at),
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`
  ).run(reservationId, stageKey, state, sentAt, now, user.email);

  applyStageDependencyRules(db, reservationId, stageKey, state, user.email);
  cleanArchiveCheck(db, reservationId);

  const row = db
    .prepare('SELECT * FROM reservation_stages WHERE reservation_id = ? AND stage_key = ?')
    .get(reservationId, stageKey) as unknown as ReservationStageRecord;

  recordAudit(db, user.email, 'update_stage', 'reservation_stage', `${reservationId}:${stageKey}`, null, {
    state,
  });
  emitAppEvent({ type: 'reservation_updated', reservationId, propertyId: res.property_id });
  scheduleInstantMirrorUpdate(db);
  return row;
}

export function updateReservationEditableFields(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  patch: {
    guestFirst?: string;
    guestLast?: string;
    actTtl?: number;
    actNote?: string;
    guestLang?: MessageLang;
    phone?: string;
    email?: string;
    reminderAtJst?: string | null;
  }
): { reRenderedDrafts: number } {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');

  const now = new Date().toISOString();
  const updates: string[] = ['modified_at = ?'];
  const params: Array<string | number | null> = [now];
  let shouldReRender = false;

  if (patch.guestFirst !== undefined) {
    updates.push('guest_first = ?');
    params.push(patch.guestFirst.trim());
    shouldReRender = true;
  }
  if (patch.guestLast !== undefined) {
    updates.push('guest_last = ?');
    params.push(patch.guestLast.trim());
    shouldReRender = true;
  }
  if (patch.actTtl !== undefined && Number.isFinite(patch.actTtl) && patch.actTtl >= 0) {
    updates.push('act_ttl = ?');
    params.push(Math.round(patch.actTtl));
    shouldReRender = true;
  }
  if (patch.actNote !== undefined) {
    updates.push('act_note = ?');
    params.push(patch.actNote.trim() || null);
  }
  if (patch.guestLang !== undefined) {
    updates.push('guest_lang = ?', `lang_source = 'manual'`);
    params.push(patch.guestLang);
    shouldReRender = true;
  }
  if (patch.phone !== undefined) {
    updates.push('phone = ?');
    params.push(patch.phone.trim() || null);
  }
  if (patch.email !== undefined) {
    updates.push('email = ?');
    params.push(patch.email.trim() || null);
  }
  if (patch.reminderAtJst !== undefined) {
    const clean = (patch.reminderAtJst || '').trim();
    if (!clean) {
      updates.push('reminder_at_jst = NULL', 'reminder_sent_at = NULL', 'reminder_error = NULL');
    } else {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(clean)) {
        throw new Error('Reminder time must be a valid JST date/time (YYYY-MM-DDTHH:mm).');
      }
      updates.push('reminder_at_jst = ?', 'reminder_sent_at = NULL', 'reminder_error = NULL');
      params.push(clean);
    }
  }

  params.push(reservationId);
  db.prepare(`UPDATE reservations SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  const reRenderedDrafts = shouldReRender ? reRenderStagedDrafts(db, reservationId, user.email) : 0;

  recordAudit(db, user.email, 'update_reservation_fields', 'reservation', reservationId, null, {
    ...patch,
    reRenderedDrafts,
  });
  emitAppEvent({ type: 'reservation_updated', reservationId, propertyId: res.property_id });
  scheduleInstantMirrorUpdate(db);
  if (patch.actTtl !== undefined) {
    void maybeSyncPier6ResLookup(db, { force: true });
  }
  return { reRenderedDrafts };
}

export function updateManualNotes(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  notes: string
): void {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');

  db.prepare(`UPDATE reservations SET manual_notes = ?, modified_at = ? WHERE id = ?`).run(
    notes.slice(0, 4000),
    new Date().toISOString(),
    reservationId
  );
  recordAudit(db, user.email, 'update_notes', 'reservation', reservationId, null, { length: notes.length });
  emitAppEvent({ type: 'reservation_updated', reservationId, propertyId: res.property_id });
  scheduleInstantMirrorUpdate(db);
}

function mapTemplateKeyToStage(templateKey: string | null | undefined): StageKey | null {
  if (!templateKey) return null;
  if (templateKey === 'Review_ABB' || templateKey === 'Review_BKG') return 'Review';
  return STAGE_KEYS.includes(templateKey as StageKey) ? (templateKey as StageKey) : null;
}

/**
 * Idempotent, per-reservation serialized message send.
 * - Executes idempotency, 5-min duplicate, and active 'check'/'sending' lock guards atomically
 *   inside `runSerializedForReservation` so concurrent requests can never race or double-send.
 * - Uses `INSERT OR IGNORE` on `messages` so concurrent Beds24 message polling never crashes delivery.
 * - Runs the closed-loop AI KB learner asynchronously in the background so Send returns immediately.
 */
export async function executeSendMessage(
  db: DatabaseSync,
  user: UserSessionInfo,
  input: {
    reservationId: number;
    body: string;
    bodyJa?: string | null;
    language: MessageLang;
    templateKey?: string | null;
    origin?: DraftOrigin;
    idempotencyKey: string;
  }
): Promise<{ job: JobRecord; deduplicated: boolean; kbProposalCreated: boolean }> {
  const res = loadOwnedReservation(db, user, input.reservationId);
  if (!res) throw new Error('Reservation not found');
  if (res.status === 'cancelled') throw new Error('Blocked: booking is cancelled.');

  const body = input.body.trim();
  if (!body) throw new Error('Message body cannot be empty');

  return runSerializedForReservation(res.id, async () => {
    // 1. Idempotency check FIRST inside lock so retries of an in-flight or finished send deduplicate cleanly
    const existingJob = findJobByIdempotencyKey(db, input.idempotencyKey);
    if (existingJob) {
      return { job: existingJob, deduplicated: true, kbProposalCreated: false };
    }

    // 2. Guard: block identical host message sent to the same booking within the last 5 minutes
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    const recentDup = db
      .prepare(
        `SELECT id FROM messages
         WHERE reservation_id = ? AND direction = 'host' AND trim(body_original) = trim(?) AND sent_at >= ?
         LIMIT 1`
      )
      .get(res.id, body, fiveMinAgo) as { id: number } | undefined;
    if (recentDup) {
      throw new Error('Identical message was already delivered to this guest moments ago.');
    }

    // 3. Guard: refuse a new send if an earlier 'sending' or uncertain 'check' send has not resolved
    const locked = db
      .prepare(`SELECT id, state FROM drafts WHERE reservation_id = ? AND state IN ('check', 'sending') LIMIT 1`)
      .get(res.id) as { id: number; state: string } | undefined;
    if (locked) {
      throw new Error(
        locked.state === 'sending'
          ? 'Another message send is already in progress for this guest. Please wait a moment.'
          : 'Earlier send has an uncertain outcome. Check OTA/Beds24, then use Action → Reset Lock before sending again.'
      );
    }

    const targetLabel = `${res.property_code} · ${res.guest_first}${input.templateKey ? ` (${input.templateKey.replace('_', ' ')})` : ''}`;
    const { job, deduplicated } = createJob(db, {
      lane: 'fast',
      action: 'send_message',
      targetLabel,
      reservationId: res.id,
      propertyId: res.property_id,
      idempotencyKey: input.idempotencyKey,
      createdBy: user.email,
    });

    if (deduplicated) {
      return { job, deduplicated: true, kbProposalCreated: false };
    }

    markJobRunning(db, job.id);
    const now = new Date().toISOString();
    let draftId: number | null = null;
    let dispatchAttempted = false;

    try {
      // Atomic claim in drafts table
      const draftIns = db
        .prepare(
          `INSERT INTO drafts (
             reservation_id, template_key, origin, language, body, body_ja, state,
             idempotency_key, updated_by, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'sending', ?, ?, ?)`
        )
        .run(
          res.id,
          input.templateKey ?? null,
          normalizeDraftOrigin(input.origin),
          input.language,
          body,
          input.bodyJa ?? null,
          input.idempotencyKey,
          user.email,
          now
        );
      draftId = Number(draftIns.lastInsertRowid);

      dispatchAttempted = true;
      const delivery = await dispatchGuestMessage(db, {
        beds24BookingId: res.beds24_ref,
        body,
        idempotencyKey: input.idempotencyKey,
      });

      if (delivery.status === 'sent') {
        const sentIso = new Date().toISOString();
        db.prepare(
          `UPDATE drafts SET state = 'sent', beds24_message_id = ?, error_detail = NULL, updated_at = ? WHERE id = ?`
        ).run(delivery.beds24MessageId, sentIso, draftId);

        // Clear lingering working draft rows on this reservation (preserve AI_Instr, and archive AI_Draft as sent so Load message still finds it)
        db.prepare(
          `UPDATE drafts SET state = 'sent', updated_at = ? WHERE reservation_id = ? AND state = 'draft' AND template_key = 'AI_Draft'`
        ).run(sentIso, res.id);
        db.prepare(
          `DELETE FROM drafts WHERE reservation_id = ? AND state = 'draft' AND COALESCE(template_key, '') NOT IN ('AI_Instr', 'AI_Draft')`
        ).run(res.id);

        const bodyJaValue = input.bodyJa ?? (input.language === 'ja' ? body : null);
        const translationStatus = input.bodyJa || input.language === 'ja' ? 'done' : 'none';
        const msgIns = db
          .prepare(
            `INSERT OR IGNORE INTO messages (beds24_message_id, reservation_id, direction, source, sent_at, body_original, body_ja, source_lang, translation_status)
             VALUES (?, ?, 'host', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            delivery.beds24MessageId,
            res.id,
            delivery.mode === 'SHADOW_SAFE' ? 'shadow_safe' : 'beds24',
            sentIso,
            body,
            bodyJaValue,
            input.language,
            translationStatus
          );
        let insertedMsgId = Number(msgIns.changes) > 0 ? Number(msgIns.lastInsertRowid) : 0;
        if (!insertedMsgId && delivery.beds24MessageId) {
          const existingMsg = db
            .prepare(`SELECT id FROM messages WHERE beds24_message_id = ?`)
            .get(delivery.beds24MessageId) as { id: number } | undefined;
          if (existingMsg) {
            insertedMsgId = existingMsg.id;
            if (bodyJaValue) {
              db.prepare(
                `UPDATE messages SET body_ja = COALESCE(body_ja, ?), source_lang = COALESCE(source_lang, ?), translation_status = CASE WHEN translation_status = 'none' THEN ? ELSE translation_status END WHERE id = ?`
              ).run(bodyJaValue, input.language, translationStatus, insertedMsgId);
            }
          }
        }

        db.prepare(`UPDATE reservations SET needs_reply = 0, reply_not_required = 0, modified_at = ? WHERE id = ?`).run(
          sentIso,
          res.id
        );

        // Mark corresponding stage Sent if a template was used
        const mappedStage = mapTemplateKeyToStage(input.templateKey);
        if (mappedStage) {
          updateStageState(db, user, res.id, mappedStage, 'Y_Sent');
        }

        const finalJob = completeJob(db, job.id, {
          status: 'completed',
          summary: delivery.detail,
          detail: { mode: delivery.mode, beds24MessageId: delivery.beds24MessageId, kbProposalCreated: false },
        });

        recordAudit(db, user.email, 'send_message', 'reservation', res.id, null, {
          mode: delivery.mode,
          beds24MessageId: delivery.beds24MessageId,
          templateKey: input.templateKey ?? null,
        });
        emitAppEvent({ type: 'message_added', reservationId: res.id, propertyId: res.property_id });

        // Closed reinforcing KB loop: run asynchronously off the Send hot path so Send returns immediately
        const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.STR_DB_PATH?.includes('str-unified-test-'));
        if (!isTest && input.origin !== 'template' && insertedMsgId > 0) {
          const lastGuest = db
            .prepare(
              `SELECT body_original FROM messages
               WHERE reservation_id = ? AND direction = 'guest'
               ORDER BY sent_at DESC LIMIT 1`
            )
            .get(res.id) as { body_original: string } | undefined;

          if (lastGuest?.body_original) {
            const bgPayload = {
              reservationId: res.id,
              propertyId: res.property_id,
              propertyCode: res.property_code,
              region: res.region,
              guestMessage: lastGuest.body_original,
              hostReply: body,
              sourceMessageId: insertedMsgId,
            };
            setImmediate(() => {
              void maybeCreateKbProposalFromHostReply(getDb(), bgPayload).catch(() => {
                // Background KB learning failure must never affect a delivered message
              });
            });
          }
        }

        return { job: finalJob, deduplicated: false, kbProposalCreated: false };
      }

      // Either 'check' (uncertain) or 'failed' (rejected before delivery)
      db.prepare(`UPDATE drafts SET state = ?, error_detail = ?, updated_at = ? WHERE id = ?`).run(
        delivery.status,
        delivery.detail,
        new Date().toISOString(),
        draftId
      );

      const finalJob = completeJob(db, job.id, {
        status: delivery.status,
        summary: delivery.detail,
        errorMessage: delivery.detail,
        detail: { draftId, mode: delivery.mode },
      });

      emitAppEvent({ type: 'reservation_updated', reservationId: res.id, propertyId: res.property_id });
      return { job: finalJob, deduplicated: false, kbProposalCreated: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected send error';
      const fallbackState = dispatchAttempted ? 'check' : 'failed';
      if (draftId !== null) {
        try {
          db.prepare(`UPDATE drafts SET state = ?, error_detail = ?, updated_at = ? WHERE id = ?`).run(
            fallbackState,
            msg,
            new Date().toISOString(),
            draftId
          );
        } catch {
          // ignore secondary cleanup error
        }
      }
      try {
        completeJob(db, job.id, {
          status: fallbackState,
          summary: msg,
          errorMessage: msg,
        });
      } catch {
        // ignore secondary cleanup error
      }
      throw err;
    }
  });
}

export async function verifyJobOutcome(
  db: DatabaseSync,
  user: UserSessionInfo,
  jobId: string
): Promise<{ job: JobRecord; verifiedDelivered: boolean; detail: string }> {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as JobRecord | undefined;
  if (!job || !job.reservation_id) {
    throw new Error('Verifiable job not found');
  }
  const res = loadOwnedReservation(db, user, job.reservation_id);
  if (!res) throw new Error('Reservation not found');

  const checkDraft = db
    .prepare(`SELECT * FROM drafts WHERE reservation_id = ? AND state = 'check' ORDER BY updated_at DESC LIMIT 1`)
    .get(res.id) as DraftRecord | undefined;

  if (!checkDraft) {
    const updated = completeJob(db, job.id, {
      status: 'completed',
      summary: 'No uncertain draft remains on this reservation.',
    });
    return { job: updated, verifiedDelivered: false, detail: 'No uncertain draft remains.' };
  }

  const verification = await verifyUncertainMessageDelivery(db, {
    reservationId: res.id,
    beds24BookingId: res.beds24_ref,
    expectedBody: checkDraft.body,
    sinceIso: checkDraft.updated_at,
  });

  const now = new Date().toISOString();
  if (verification.confirmedDelivered) {
    db.prepare(`UPDATE drafts SET state = 'sent', beds24_message_id = ?, error_detail = NULL, updated_at = ? WHERE id = ?`).run(
      verification.beds24MessageId,
      now,
      checkDraft.id
    );
    const mappedStage = mapTemplateKeyToStage(checkDraft.template_key);
    if (mappedStage) {
      updateStageState(db, user, res.id, mappedStage, 'Y_Sent');
    }
    const updated = completeJob(db, job.id, {
      status: 'completed',
      summary: `Verified delivered: ${verification.detail}`,
    });
    return { job: updated, verifiedDelivered: true, detail: verification.detail };
  }

  // Confirmed NOT delivered -> safely clear 'check' back to editable 'draft'
  db.prepare(`UPDATE drafts SET state = 'draft', error_detail = ?, updated_at = ? WHERE id = ?`).run(
    verification.detail,
    now,
    checkDraft.id
  );
  const updated = completeJob(db, job.id, {
    status: 'failed',
    summary: `Verified not delivered: ${verification.detail}`,
    errorMessage: verification.detail,
  });
  return { job: updated, verifiedDelivered: false, detail: verification.detail };
}

/**
 * Verifies any uncertain ('check'/'sending') send lock directly on a reservation against live Beds24.
 * If delivered -> marks draft sent & stage Y_Sent; if not delivered -> clears lock so user can press Send.
 */
export async function verifyReservationSendLock(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number
): Promise<{ verifiedDelivered: boolean; unlocked: boolean; detail: string }> {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');

  return runSerializedForReservation(res.id, async () => {
    const checkDraft = db
      .prepare(
        `SELECT * FROM drafts
         WHERE reservation_id = ? AND state IN ('check', 'sending')
         ORDER BY updated_at DESC LIMIT 1`
      )
      .get(res.id) as DraftRecord | undefined;

    if (!checkDraft) {
      return { verifiedDelivered: false, unlocked: true, detail: 'No active send lock on this reservation.' };
    }

    const openJobs = db
      .prepare(
        `SELECT id FROM jobs
         WHERE reservation_id = ? AND action = 'send_message' AND status IN ('check', 'running')`
      )
      .all(res.id) as Array<{ id: string }>;

    const verification = await verifyUncertainMessageDelivery(db, {
      reservationId: res.id,
      beds24BookingId: res.beds24_ref,
      expectedBody: checkDraft.body,
      sinceIso: checkDraft.updated_at,
    });

    const now = new Date().toISOString();
    if (verification.confirmedDelivered) {
      db.prepare(
        `UPDATE drafts SET state = 'sent', beds24_message_id = ?, error_detail = NULL, updated_at = ? WHERE id = ?`
      ).run(verification.beds24MessageId, now, checkDraft.id);
      // Clear any leftover secondary lock rows on this reservation so the thread unlocks cleanly
      db.prepare(
        `UPDATE drafts SET state = 'sent', error_detail = NULL, updated_at = ?
         WHERE reservation_id = ? AND id != ? AND state IN ('check', 'sending')`
      ).run(now, res.id, checkDraft.id);

      db.prepare(`UPDATE reservations SET needs_reply = 0, reply_not_required = 0, modified_at = ? WHERE id = ?`).run(
        now,
        res.id
      );

      const mappedStage = mapTemplateKeyToStage(checkDraft.template_key);
      if (mappedStage) {
        updateStageState(db, user, res.id, mappedStage, 'Y_Sent');
      }
      for (const j of openJobs) {
        completeJob(db, j.id, { status: 'completed', summary: `Verified delivered: ${verification.detail}` });
      }
      recordAudit(db, user.email, 'verify_send_lock', 'reservation', res.id, null, {
        verifiedDelivered: true,
        draftId: checkDraft.id,
        detail: verification.detail,
      });
      emitAppEvent({ type: 'message_added', reservationId: res.id, propertyId: res.property_id });
      return { verifiedDelivered: true, unlocked: true, detail: verification.detail };
    }

    db.prepare(
      `UPDATE drafts SET state = 'draft', error_detail = NULL, updated_at = ?
       WHERE reservation_id = ? AND state IN ('check', 'sending')`
    ).run(now, res.id);
    for (const j of openJobs) {
      completeJob(db, j.id, {
        status: 'failed',
        summary: `Verified not delivered: ${verification.detail}`,
        errorMessage: verification.detail,
      });
    }
    recordAudit(db, user.email, 'verify_send_lock', 'reservation', res.id, null, {
      verifiedDelivered: false,
      draftId: checkDraft.id,
      detail: verification.detail,
    });
    emitAppEvent({ type: 'reservation_updated', reservationId: res.id, propertyId: res.property_id });
    return { verifiedDelivered: false, unlocked: true, detail: verification.detail };
  });
}

/**
 * Manual owner override after checking OTA / Beds24 directly:
 * resets any 'check'/'sending' send lock back to editable 'draft' so Send can be pressed again.
 */
export async function resetReservationSendLock(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number
): Promise<{ unlocked: boolean; clearedCount: number }> {
  const res = loadOwnedReservation(db, user, reservationId);
  if (!res) throw new Error('Reservation not found');

  return runSerializedForReservation(res.id, async () => {
    const now = new Date().toISOString();
    const upd = db
      .prepare(
        `UPDATE drafts
         SET state = 'draft', error_detail = NULL, updated_at = ?
         WHERE reservation_id = ? AND state IN ('check', 'sending')`
      )
      .run(now, res.id);

    const openJobs = db
      .prepare(
        `SELECT id FROM jobs
         WHERE reservation_id = ? AND action = 'send_message' AND status IN ('check', 'running')`
      )
      .all(res.id) as Array<{ id: string }>;
    for (const j of openJobs) {
      completeJob(db, j.id, {
        status: 'failed',
        summary: 'Send lock manually reset by user after checking OTA/Beds24.',
        errorMessage: 'Send lock manually reset by user.',
      });
    }

    recordAudit(db, user.email, 'reset_send_lock', 'reservation', res.id, null, {
      clearedDrafts: Number(upd.changes || 0),
      clearedJobs: openJobs.length,
    });
    emitAppEvent({ type: 'reservation_updated', reservationId: res.id, propertyId: res.property_id });
    return { unlocked: true, clearedCount: Number(upd.changes || 0) };
  });
}
