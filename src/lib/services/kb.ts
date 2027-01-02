import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import type {
  FaqTemplateRecord,
  KbBootstrapQuestion,
  KbCategory,
  KbEntryRecord,
  KbProposalRecord,
  KbScope,
  MessageLang,
  PropertyRecord,
  UserSessionInfo,
} from '../types';
import { formatPropertySpecsForAi, parsePropertySpecsJson } from '../property-specs';
import { extractKbProposalFromExchange, generateBootstrapQuestionsFromSource } from './ai';
import { assertPropertyAccess } from './auth';
import { emitAppEvent } from './events';
import { scheduleInstantMirrorUpdate } from './mirror';
import { readSettings } from './settings';
import { buildReservationTemplateVars, renderTemplateBody, validateTemplateSyntax } from './templates';

export function getActiveKbForProperty(
  db: DatabaseSync,
  propertyId: number,
  region: string
): KbEntryRecord[] {
  const rows = db
    .prepare(
      `SELECT k.*, p.code AS property_code
       FROM kb_entries k
       LEFT JOIN properties p ON p.id = k.property_id
       WHERE k.status = 'active'
         AND k.category != 'dining'
         AND (
           k.scope = 'global'
           OR (k.scope = 'region' AND k.region = ?)
           OR (k.scope = 'property' AND k.property_id = ?)
         )
       ORDER BY CASE k.scope WHEN 'property' THEN 0 WHEN 'region' THEN 1 ELSE 2 END, k.category, k.id DESC`
    )
    .all(region, propertyId) as unknown as KbEntryRecord[];

  const propRow = db
    .prepare('SELECT code, specs_json, updated_at FROM properties WHERE id = ?')
    .get(propertyId) as { code: string; specs_json?: string; updated_at: string } | undefined;
  if (propRow) {
    const formatted = formatPropertySpecsForAi(parsePropertySpecsJson(propRow.specs_json, propRow.code));
    if (formatted) {
      rows.unshift({
        id: -propertyId,
        scope: 'property',
        region,
        property_id: propertyId,
        property_code: propRow.code,
        category: 'amenities',
        question: 'Structured Unit Specs (Floors, Bedrooms, Toilets, Baths & Equipment)',
        answer_en: formatted,
        answer_ja: null,
        status: 'active',
        source_type: 'manual',
        source_ref: 'properties.specs_json',
        needs_review: 0,
        review_note: null,
        evidence_status: 'verified',
        record_code: null,
        updated_by: 'system',
        updated_at: propRow.updated_at,
      } as KbEntryRecord);
    }
  }
  return rows;
}

export function listKbEntriesForUser(
  db: DatabaseSync,
  user: UserSessionInfo,
  filters: {
    propertyId?: number | null;
    scope?: KbScope | '';
    category?: string;
    query?: string;
    needsReviewOnly?: boolean;
  } = {}
): KbEntryRecord[] {
  const where: string[] = [`k.status = 'active'`, `k.category != 'dining'`];
  const params: Array<string | number> = [];

  if (user.role !== 'owner') {
    if (!user.allowedPropertyIds.length) {
      where.push(`k.scope = 'global'`);
    } else {
      const ph = user.allowedPropertyIds.map(() => '?').join(',');
      where.push(`(k.scope = 'global' OR k.property_id IN (${ph}) OR (k.scope = 'region' AND k.region IN (SELECT DISTINCT region FROM properties WHERE id IN (${ph}))))`);
      params.push(...user.allowedPropertyIds, ...user.allowedPropertyIds);
    }
  }

  if (filters.scope) {
    where.push('k.scope = ?');
    params.push(filters.scope);
  }
  if (filters.propertyId) {
    where.push('k.property_id = ?');
    params.push(filters.propertyId);
  }
  if (filters.category) {
    where.push('k.category = ?');
    params.push(filters.category);
  }
  if (filters.needsReviewOnly) {
    where.push('k.needs_review = 1');
  }
  if (filters.query && filters.query.trim()) {
    const q = `%${filters.query.trim().toLowerCase()}%`;
    where.push(`(lower(k.question) LIKE ? OR lower(k.answer_en) LIKE ? OR lower(COALESCE(k.answer_ja, '')) LIKE ?)`);
    params.push(q, q, q);
  }

  return db
    .prepare(
      `SELECT k.*, p.code AS property_code, p.name_en AS property_name
       FROM kb_entries k
       LEFT JOIN properties p ON p.id = k.property_id
       WHERE ${where.join(' AND ')}
       ORDER BY CASE k.scope WHEN 'property' THEN 0 WHEN 'region' THEN 1 ELSE 2 END, k.id ASC`
    )
    .all(...params) as unknown as KbEntryRecord[];
}

export function createKbEntry(
  db: DatabaseSync,
  input: {
    scope: KbScope;
    region?: string | null;
    propertyId?: number | null;
    category: KbCategory;
    question: string;
    answerEn: string;
    answerJa?: string | null;
    sourceType?: 'bootstrap' | 'guest_loop' | 'manual' | 'sheet_import' | 'verified_research';
    sourceRef?: string | null;
    needsReview?: boolean;
    reviewNote?: string | null;
    evidenceStatus?: string;
    recordCode?: string | null;
  },
  actorEmail: string
): KbEntryRecord {
  const now = new Date().toISOString();
  const propId = input.scope === 'property' ? input.propertyId ?? null : null;
  const region = input.scope === 'region' ? input.region ?? null : null;

  const res = db
    .prepare(
      `INSERT INTO kb_entries (
         scope, region, property_id, category, question, answer_en, answer_ja, status,
         source_type, source_ref, needs_review, review_note, evidence_status, record_code,
         updated_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.scope,
      region,
      propId,
      input.category,
      input.question.trim(),
      input.answerEn.trim(),
      input.answerJa?.trim() || null,
      input.sourceType || 'manual',
      input.sourceRef || null,
      input.needsReview ? 1 : 0,
      input.reviewNote?.trim() || null,
      input.evidenceStatus || (input.needsReview ? 'needs_review' : 'verified'),
      input.recordCode?.trim() || null,
      actorEmail,
      now
    );

  const created = db
    .prepare(
      `SELECT k.*, p.code AS property_code FROM kb_entries k LEFT JOIN properties p ON p.id = k.property_id WHERE k.id = ?`
    )
    .get(Number(res.lastInsertRowid)) as unknown as KbEntryRecord;

  recordAudit(db, actorEmail, 'create_kb_entry', 'kb_entry', created.id, null, created);
  emitAppEvent({ type: 'kb_updated', propertyId: propId ?? undefined });
  scheduleInstantMirrorUpdate(db);
  return created;
}

export function updateKbEntry(
  db: DatabaseSync,
  id: number,
  patch: Partial<{
    category: KbCategory;
    question: string;
    answerEn: string;
    answerJa: string | null;
    status: 'active' | 'archived';
    needsReview: boolean;
    reviewNote: string | null;
    evidenceStatus: string;
  }>,
  actorEmail: string
): KbEntryRecord | null {
  const before = db.prepare('SELECT * FROM kb_entries WHERE id = ?').get(id) as KbEntryRecord | undefined;
  if (!before) return null;

  const now = new Date().toISOString();
  const nextNeedsReview =
    patch.needsReview !== undefined ? (patch.needsReview ? 1 : 0) : (before.needs_review ?? 0);
  const nextEvidence =
    patch.evidenceStatus ??
    (patch.needsReview === false ? 'verified' : before.evidence_status || 'verified');
  const nextReviewNote =
    patch.reviewNote !== undefined
      ? patch.reviewNote?.trim() || null
      : patch.needsReview === false
        ? null
        : before.review_note ?? null;

  db.prepare(
    `UPDATE kb_entries
     SET category = ?, question = ?, answer_en = ?, answer_ja = ?, status = ?,
         needs_review = ?, review_note = ?, evidence_status = ?, updated_by = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    patch.category ?? before.category,
    patch.question !== undefined ? patch.question.trim() : before.question,
    patch.answerEn !== undefined ? patch.answerEn.trim() : before.answer_en,
    patch.answerJa !== undefined ? patch.answerJa : before.answer_ja,
    patch.status ?? before.status,
    nextNeedsReview,
    nextReviewNote,
    nextEvidence,
    actorEmail,
    now,
    id
  );

  const after = db
    .prepare(
      `SELECT k.*, p.code AS property_code FROM kb_entries k LEFT JOIN properties p ON p.id = k.property_id WHERE k.id = ?`
    )
    .get(id) as unknown as KbEntryRecord;

  recordAudit(db, actorEmail, 'update_kb_entry', 'kb_entry', id, before, after);
  emitAppEvent({ type: 'kb_updated', propertyId: after.property_id ?? undefined });
  scheduleInstantMirrorUpdate(db);
  return after;
}

export function listPendingKbProposals(db: DatabaseSync, user: UserSessionInfo): KbProposalRecord[] {
  if (user.role === 'owner') {
    return db
      .prepare(
        `SELECT kp.*, p.code AS property_code
         FROM kb_proposals kp
         LEFT JOIN properties p ON p.id = kp.property_id
         WHERE kp.status = 'pending'
         ORDER BY kp.created_at DESC`
      )
      .all() as unknown as KbProposalRecord[];
  }
  if (!user.allowedPropertyIds.length) return [];
  const ph = user.allowedPropertyIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT kp.*, p.code AS property_code
       FROM kb_proposals kp
       LEFT JOIN properties p ON p.id = kp.property_id
       WHERE kp.status = 'pending' AND (kp.scope = 'global' OR kp.property_id IN (${ph}))
       ORDER BY kp.created_at DESC`
    )
    .all(...user.allowedPropertyIds) as unknown as KbProposalRecord[];
}

export function reviewKbProposal(
  db: DatabaseSync,
  proposalId: number,
  decision: 'approve' | 'dismiss',
  actorEmail: string,
  edits?: { question?: string; answerEn?: string; answerJa?: string | null; scope?: KbScope; category?: KbCategory }
): { proposal: KbProposalRecord; entry: KbEntryRecord | null } | null {
  const proposal = db.prepare('SELECT * FROM kb_proposals WHERE id = ?').get(proposalId) as
    | KbProposalRecord
    | undefined;
  if (!proposal || proposal.status !== 'pending') return null;

  const now = new Date().toISOString();
  let entry: KbEntryRecord | null = null;

  if (decision === 'approve') {
    const scope = edits?.scope ?? proposal.scope;
    const category = edits?.category ?? proposal.category;
    const question = (edits?.question ?? proposal.question).trim();
    const answerEn = (edits?.answerEn ?? proposal.proposed_answer_en).trim();
    const answerJa = edits?.answerJa !== undefined ? edits.answerJa : proposal.proposed_answer_ja;

    if (proposal.target_kb_id) {
      entry = updateKbEntry(db, proposal.target_kb_id, { category, question, answerEn, answerJa }, actorEmail);
    } else {
      entry = createKbEntry(
        db,
        {
          scope,
          region: proposal.region,
          propertyId: proposal.property_id,
          category,
          question,
          answerEn,
          answerJa,
          sourceType: 'guest_loop',
          sourceRef: proposal.source_reservation_id ? `res:${proposal.source_reservation_id}` : null,
        },
        actorEmail
      );
    }

    db.prepare(
      `UPDATE kb_proposals SET status = 'approved', reviewed_by = ?, reviewed_at = ? WHERE id = ?`
    ).run(actorEmail, now, proposalId);
  } else {
    db.prepare(
      `UPDATE kb_proposals SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE id = ?`
    ).run(actorEmail, now, proposalId);
  }

  const updated = db.prepare('SELECT * FROM kb_proposals WHERE id = ?').get(proposalId) as unknown as KbProposalRecord;
  recordAudit(db, actorEmail, `kb_proposal_${decision}`, 'kb_proposal', proposalId, proposal, updated);
  emitAppEvent({ type: 'kb_updated', propertyId: proposal.property_id ?? undefined });
  return { proposal: updated, entry };
}

/**
 * Closed reinforcing loop: inspects the latest guest question + host's actual reply
 * and creates a human-on-the-loop KB proposal when new reusable knowledge is detected.
 */
export async function maybeCreateKbProposalFromHostReply(
  db: DatabaseSync,
  input: {
    reservationId: number;
    propertyId: number;
    propertyCode: string;
    region: string;
    guestMessage: string;
    hostReply: string;
    sourceMessageId?: number | null;
  }
): Promise<KbProposalRecord | null> {
  const settings = readSettings(db);
  if (!settings.kb_auto_learn) return null;

  const existingKb = getActiveKbForProperty(db, input.propertyId, input.region);
  const extracted = await extractKbProposalFromExchange({
    propertyCode: input.propertyCode,
    region: input.region,
    guestMessage: input.guestMessage,
    hostReply: input.hostReply,
    existingKb,
    model: settings.ai_model_fast,
  });

  if (!extracted || !extracted.shouldPropose) return null;

  // Deduplicate against pending proposals for the same property & question
  const duplicate = db
    .prepare(
      `SELECT id FROM kb_proposals
       WHERE status = 'pending' AND COALESCE(property_id, 0) = COALESCE(?, 0) AND lower(question) = lower(?)`
    )
    .get(extracted.scope === 'property' ? input.propertyId : null, extracted.question) as
    | { id: number }
    | undefined;
  if (duplicate) return null;

  const res = db
    .prepare(
      `INSERT INTO kb_proposals (
         scope, region, property_id, category, question, proposed_answer_en, proposed_answer_ja,
         source_reservation_id, source_message_id, target_kb_id, rationale, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      extracted.scope,
      extracted.scope === 'region' ? input.region : null,
      extracted.scope === 'property' ? input.propertyId : null,
      extracted.category,
      extracted.question,
      extracted.answerEn,
      extracted.answerJa,
      input.reservationId,
      input.sourceMessageId ?? null,
      extracted.targetKbId,
      extracted.rationale,
      new Date().toISOString()
    );

  const created = db
    .prepare(
      `SELECT kp.*, p.code AS property_code FROM kb_proposals kp LEFT JOIN properties p ON p.id = kp.property_id WHERE kp.id = ?`
    )
    .get(Number(res.lastInsertRowid)) as unknown as KbProposalRecord;

  emitAppEvent({ type: 'kb_updated', propertyId: input.propertyId });
  return created;
}

export function listBootstrapQuestions(db: DatabaseSync): KbBootstrapQuestion[] {
  return db
    .prepare(
      `SELECT q.*, p.code AS property_code
       FROM kb_bootstrap_questions q
       LEFT JOIN properties p ON p.id = q.property_id
       ORDER BY CASE q.status WHEN 'pending' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, q.id ASC`
    )
    .all() as unknown as KbBootstrapQuestion[];
}

export async function createBootstrapQuestionsFromText(
  db: DatabaseSync,
  input: { propertyId: number | null; sourceText: string },
  actorEmail: string
): Promise<KbBootstrapQuestion[]> {
  const settings = readSettings(db);
  const prop = input.propertyId
    ? (db.prepare('SELECT id, code FROM properties WHERE id = ?').get(input.propertyId) as
        | { id: number; code: string }
        | undefined)
    : undefined;

  const generated = await generateBootstrapQuestionsFromSource({
    propertyCode: prop?.code ?? null,
    sourceText: input.sourceText,
    model: settings.ai_model_pro,
  });

  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO kb_bootstrap_questions (property_id, scope, topic, question, context_snippet, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?)`
  );

  const createdIds: number[] = [];
  for (const item of generated) {
    const r = stmt.run(
      prop?.id ?? null,
      prop ? 'property' : 'global',
      item.topic,
      item.question,
      item.contextSnippet,
      now
    );
    createdIds.push(Number(r.lastInsertRowid));
  }

  recordAudit(db, actorEmail, 'kb_bootstrap_analyze', 'kb_bootstrap', prop?.code || 'global', null, {
    createdCount: createdIds.length,
  });
  emitAppEvent({ type: 'kb_updated', propertyId: prop?.id });

  return listBootstrapQuestions(db);
}

export function answerBootstrapQuestion(
  db: DatabaseSync,
  questionId: number,
  input: { answer?: string; skip?: boolean; category?: KbCategory },
  actorEmail: string
): { question: KbBootstrapQuestion; entry: KbEntryRecord | null } | null {
  const row = db
    .prepare(
      `SELECT q.*, p.region AS prop_region
       FROM kb_bootstrap_questions q
       LEFT JOIN properties p ON p.id = q.property_id
       WHERE q.id = ?`
    )
    .get(questionId) as (KbBootstrapQuestion & { prop_region: string | null }) | undefined;
  if (!row) return null;

  const now = new Date().toISOString();
  if (input.skip) {
    db.prepare(`UPDATE kb_bootstrap_questions SET status = 'skipped', answered_at = ? WHERE id = ?`).run(
      now,
      questionId
    );
    const updated = db.prepare('SELECT * FROM kb_bootstrap_questions WHERE id = ?').get(questionId) as unknown as KbBootstrapQuestion;
    return { question: updated, entry: null };
  }

  const cleanAnswer = (input.answer || '').trim();
  if (!cleanAnswer) throw new Error('Answer cannot be empty');

  db.prepare(
    `UPDATE kb_bootstrap_questions SET answer = ?, status = 'answered', answered_at = ? WHERE id = ?`
  ).run(cleanAnswer, now, questionId);

  const entry = createKbEntry(
    db,
    {
      scope: row.scope,
      region: row.scope === 'region' ? row.prop_region : null,
      propertyId: row.property_id,
      category: input.category || 'policy',
      question: row.question,
      answerEn: cleanAnswer,
      answerJa: null,
      sourceType: 'bootstrap',
      sourceRef: `bootstrap:${questionId}`,
    },
    actorEmail
  );

  const updated = db.prepare('SELECT * FROM kb_bootstrap_questions WHERE id = ?').get(questionId) as unknown as KbBootstrapQuestion;
  return { question: updated, entry };
}

/* ==================== FAQ TEMPLATES PER PROPERTY ==================== */

export function listFaqsForProperty(
  db: DatabaseSync,
  user: UserSessionInfo,
  propertyId: number | null,
  language?: MessageLang | '',
  options?: { includeGlobal?: boolean }
): FaqTemplateRecord[] {
  if (propertyId !== null) {
    assertPropertyAccess(user, propertyId);
  }
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (propertyId === null) {
    where.push('f.property_id IS NULL');
  } else if (options?.includeGlobal) {
    where.push('(f.property_id = ? OR f.property_id IS NULL)');
    params.push(propertyId);
  } else {
    where.push('f.property_id = ?');
    params.push(propertyId);
  }
  if (language && !options?.includeGlobal) {
    where.push('f.language = ?');
    params.push(language);
  }

  const rows = db
    .prepare(
      `SELECT f.*, p.code AS property_code
       FROM faq_templates f
       LEFT JOIN properties p ON p.id = f.property_id
       WHERE ${where.join(' AND ')}
       ORDER BY f.sort_order ASC, f.title ASC, f.language ASC`
    )
    .all(...params) as unknown as FaqTemplateRecord[];

  if (!options?.includeGlobal) return rows;

  // Merge Global + Property FAQs for Inbox with graceful language fallback:
  // Priority per faq_key: exact language + property (4) > exact language + global (3) > EN + property (2) > EN + global (1) > any (0)
  const targetLang = language || 'en';
  const rank = (r: FaqTemplateRecord) => {
    const langScore = r.language === targetLang ? 2 : r.language === 'en' ? 1 : 0;
    const scopeScore = r.property_id !== null ? 1 : 0;
    return langScore * 2 + scopeScore;
  };
  const bestByKey = new Map<string, FaqTemplateRecord>();
  for (const r of rows) {
    const prev = bestByKey.get(r.faq_key);
    if (!prev || rank(r) > rank(prev)) {
      bestByKey.set(r.faq_key, r);
    }
  }
  return [...bestByKey.values()]
    .map((r) =>
      language && r.language !== language
        ? { ...r, title: `${r.title} (${r.language.toUpperCase()})` }
        : r
    )
    .sort((a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title));
}

/**
 * Loads merged Property + Global FAQs for AI Draft grounding.
 * Priority per `faq_key`: property-specific > global, and target language > English fallback.
 */
export function getActiveFaqsForAi(
  db: DatabaseSync,
  propertyId: number,
  language: MessageLang
): FaqTemplateRecord[] {
  const langs = language === 'en' ? ['en'] : [language, 'en'];
  const placeholders = langs.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT f.*, p.code AS property_code
       FROM faq_templates f
       LEFT JOIN properties p ON p.id = f.property_id
       WHERE (f.property_id = ? OR f.property_id IS NULL)
         AND f.language IN (${placeholders})
         AND trim(COALESCE(f.body, '')) != ''
       ORDER BY f.sort_order ASC, f.title ASC`
    )
    .all(propertyId, ...langs) as unknown as FaqTemplateRecord[];

  const rank = (r: FaqTemplateRecord) =>
    (r.property_id !== null ? 2 : 0) + (r.language === language ? 1 : 0);

  const bestByKey = new Map<string, FaqTemplateRecord>();
  for (const r of rows) {
    const prev = bestByKey.get(r.faq_key);
    if (!prev || rank(r) > rank(prev)) {
      bestByKey.set(r.faq_key, r);
    }
  }

  return [...bestByKey.values()].sort((a, b) => {
    const scopeDiff = (a.property_id !== null ? 0 : 1) - (b.property_id !== null ? 0 : 1);
    return scopeDiff || a.sort_order - b.sort_order || a.title.localeCompare(b.title);
  });
}

export function upsertFaqTemplate(
  db: DatabaseSync,
  input: {
    id?: number;
    propertyId: number | null;
    faqKey: string;
    title: string;
    language: MessageLang;
    body: string;
    needsReview?: boolean;
    reviewNote?: string | null;
    sortOrder?: number;
  },
  actorEmail: string
): FaqTemplateRecord {
  const syntaxErr = validateTemplateSyntax(input.body);
  if (syntaxErr) throw new Error(syntaxErr);
  if (!input.title.trim()) throw new Error('FAQ title is required.');

  const cleanKey = input.faqKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_|_$/g, '');
  if (!cleanKey) throw new Error('Valid FAQ key is required.');

  const now = new Date().toISOString();
  const needsReview = input.needsReview ? 1 : 0;
  const reviewNote = needsReview ? input.reviewNote?.trim() || null : null;

  let rowId: number;
  // Guard: only update by `input.id` if that row matches the exact requested (propertyId, language)
  // so switching languages in the editor can NEVER overwrite another language's FAQ row.
  const idMatch = input.id
    ? (db
        .prepare('SELECT id, property_id, language FROM faq_templates WHERE id = ?')
        .get(input.id) as { id: number; property_id: number | null; language: string } | undefined)
    : undefined;
  const safeUpdateId =
    idMatch && idMatch.language === input.language && (idMatch.property_id ?? null) === (input.propertyId ?? null)
      ? idMatch.id
      : undefined;

  if (safeUpdateId) {
    db.prepare(
      `UPDATE faq_templates
       SET title = ?, body = ?, needs_review = ?, review_note = ?, sort_order = COALESCE(?, sort_order),
           updated_by = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      input.title.trim(),
      input.body.trim(),
      needsReview,
      reviewNote,
      input.sortOrder ?? null,
      actorEmail,
      now,
      safeUpdateId
    );
    // Keep title consistent across all languages of the same FAQ key in this scope
    if (input.propertyId === null) {
      db.prepare(
        `UPDATE faq_templates SET title = ?, updated_by = ?, updated_at = ?
         WHERE property_id IS NULL AND faq_key = ?`
      ).run(input.title.trim(), actorEmail, now, cleanKey);
    } else {
      db.prepare(
        `UPDATE faq_templates SET title = ?, updated_by = ?, updated_at = ?
         WHERE property_id = ? AND faq_key = ?`
      ).run(input.title.trim(), actorEmail, now, input.propertyId, cleanKey);
    }
    rowId = safeUpdateId;
  } else {
    const existing = db
      .prepare(
        `SELECT id FROM faq_templates
         WHERE COALESCE(property_id, 0) = COALESCE(?, 0) AND faq_key = ? AND language = ?`
      )
      .get(input.propertyId, cleanKey, input.language) as { id: number } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE faq_templates
         SET title = ?, body = ?, needs_review = ?, review_note = ?, sort_order = COALESCE(?, sort_order),
             updated_by = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        input.title.trim(),
        input.body.trim(),
        needsReview,
        reviewNote,
        input.sortOrder ?? null,
        actorEmail,
        now,
        existing.id
      );
      rowId = existing.id;
    } else {
      const ins = db
        .prepare(
          `INSERT INTO faq_templates (property_id, faq_key, title, language, body, needs_review, review_note, sort_order, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.propertyId,
          cleanKey,
          input.title.trim(),
          input.language,
          input.body.trim(),
          needsReview,
          reviewNote,
          input.sortOrder ?? 50,
          actorEmail,
          now
        );
      rowId = Number(ins.lastInsertRowid);
    }
  }

  const saved = db
    .prepare(`SELECT f.*, p.code AS property_code FROM faq_templates f LEFT JOIN properties p ON p.id = f.property_id WHERE f.id = ?`)
    .get(rowId) as unknown as FaqTemplateRecord;
  recordAudit(db, actorEmail, 'upsert_faq', 'faq_template', saved.id, null, {
    propertyId: saved.property_id,
    faqKey: saved.faq_key,
    language: saved.language,
    needsReview: saved.needs_review,
  });
  emitAppEvent({ type: 'kb_updated', propertyId: saved.property_id ?? undefined });
  scheduleInstantMirrorUpdate(db);
  return saved;
}

export function deleteFaqTemplate(db: DatabaseSync, id: number, actorEmail: string): boolean {
  const existing = db.prepare('SELECT * FROM faq_templates WHERE id = ?').get(id) as FaqTemplateRecord | undefined;
  if (!existing) return false;
  db.prepare('DELETE FROM faq_templates WHERE id = ?').run(id);
  recordAudit(db, actorEmail, 'delete_faq', 'faq_template', id, existing, null);
  emitAppEvent({ type: 'kb_updated', propertyId: existing.property_id ?? undefined });
  scheduleInstantMirrorUpdate(db);
  return true;
}

export function renderFaqForReservation(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  faqKey: string,
  language?: MessageLang
): { rendered: string; unresolved: string[]; title: string; language: MessageLang; needsReview: boolean } | null {
  const res = db
    .prepare('SELECT * FROM reservations WHERE id = ?')
    .get(reservationId) as
    | {
        id: number;
        property_id: number;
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
  if (!res) return null;
  assertPropertyAccess(user, res.property_id);

  const targetLang: MessageLang = language || res.guest_lang || 'en';
  const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(res.property_id) as unknown as PropertyRecord;
  if (!prop) return null;

  // Graceful lookup: (property, targetLang) -> (global, targetLang) -> (property, en) -> (global, en) -> any language
  const faq =
    (db
      .prepare('SELECT * FROM faq_templates WHERE property_id = ? AND faq_key = ? AND language = ?')
      .get(res.property_id, faqKey, targetLang) as FaqTemplateRecord | undefined) ||
    (db
      .prepare('SELECT * FROM faq_templates WHERE property_id IS NULL AND faq_key = ? AND language = ?')
      .get(faqKey, targetLang) as FaqTemplateRecord | undefined) ||
    (targetLang !== 'en'
      ? (db
          .prepare("SELECT * FROM faq_templates WHERE property_id = ? AND faq_key = ? AND language = 'en'")
          .get(res.property_id, faqKey) as FaqTemplateRecord | undefined) ||
        (db
          .prepare("SELECT * FROM faq_templates WHERE property_id IS NULL AND faq_key = ? AND language = 'en'")
          .get(faqKey) as FaqTemplateRecord | undefined)
      : undefined) ||
    (db
      .prepare('SELECT * FROM faq_templates WHERE (property_id = ? OR property_id IS NULL) AND faq_key = ? ORDER BY property_id IS NULL ASC LIMIT 1')
      .get(res.property_id, faqKey) as FaqTemplateRecord | undefined);

  if (!faq) return null;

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
      adults: res.act_ttl ?? res.adults,
      children: res.act_ttl ? 0 : res.children,
    },
    targetLang,
    { db }
  );

  const { rendered, unresolved } = renderTemplateBody(faq.body, vars);
  return {
    rendered,
    unresolved,
    title: faq.title,
    language: faq.language,
    needsReview: faq.needs_review === 1,
  };
}
