import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import type { MessageLang, PropertyRecord, TemplateKey, TemplateRecord } from '../types';

export function computeTemplateHash(body: string): string {
  return crypto.createHash('sha256').update(body.replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 16);
}

/**
 * Guardrail for M_Temp edits: supports {{variable_name}} and balanced {{#if var_name}}...{{/if}} blocks.
 */
export function validateTemplateSyntax(body: string): string | null {
  if (!body.trim()) return 'Template body cannot be empty.';
  if (body.length > 8000) return 'Template body exceeds 8,000 characters.';

  // Check balanced {{#if ...}} and {{/if}}
  const opens = (body.match(/\{\{#if\s+[a-zA-Z0-9_]+\s*\}\}/g) || []).length;
  const closes = (body.match(/\{\{\/if\}\}/g) || []).length;
  if (opens !== closes) {
    return 'Unbalanced conditional block: every {{#if variable}} must have a matching {{/if}}.';
  }

  // Strip valid {{variable_name}}, {{#if var_name}}, and {{/if}} tokens, then check for stray braces
  const stripped = body
    .replace(/\{\{#if\s+[a-zA-Z0-9_]+\s*\}\}/g, '')
    .replace(/\{\{\/if\}\}/g, '')
    .replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, '');
  if (stripped.includes('{{') || stripped.includes('}}')) {
    return 'Malformed variable placeholder detected. Use {{variable_name}} or {{#if variable}}...{{/if}}.';
  }
  return null;
}

/**
 * Resolves the effective template for a property:
 * 1. Exact property override (property_id, template_key, language)
 * 2. Global default (scope='global', template_key, language)
 * 3. Fallback to English if requested language has no template yet
 */
export function resolveEffectiveTemplate(
  db: DatabaseSync,
  propertyId: number,
  templateKey: TemplateKey,
  language: MessageLang
): { template: TemplateRecord; isOverride: boolean; fallbackLang: boolean } | null {
  const propMatch = db
    .prepare(
      `SELECT * FROM templates
       WHERE scope = 'property' AND property_id = ? AND template_key = ? AND language = ?`
    )
    .get(propertyId, templateKey, language) as TemplateRecord | undefined;
  if (propMatch) return { template: propMatch, isOverride: true, fallbackLang: false };

  const globalMatch = db
    .prepare(
      `SELECT * FROM templates
       WHERE scope = 'global' AND property_id IS NULL AND template_key = ? AND language = ?`
    )
    .get(templateKey, language) as TemplateRecord | undefined;
  if (globalMatch) return { template: globalMatch, isOverride: false, fallbackLang: false };

  if (language !== 'en') {
    const propEn = db
      .prepare(
        `SELECT * FROM templates
         WHERE scope = 'property' AND property_id = ? AND template_key = ? AND language = 'en'`
      )
      .get(propertyId, templateKey) as TemplateRecord | undefined;
    if (propEn) return { template: propEn, isOverride: true, fallbackLang: true };

    const globalEn = db
      .prepare(
        `SELECT * FROM templates
         WHERE scope = 'global' AND property_id IS NULL AND template_key = ? AND language = 'en'`
      )
      .get(templateKey) as TemplateRecord | undefined;
    if (globalEn) return { template: globalEn, isOverride: false, fallbackLang: true };
  }

  return null;
}

/**
 * Guest display name rule:
 * - Japanese ('ja'): Last Name only + '様'
 * - Other ('en', 'zh-TW', 'zh-CN'): First Name only
 */
export function computeGuestDisplayName(
  guestFirst: string | null | undefined,
  guestLast: string | null | undefined,
  language: MessageLang = 'en'
): string {
  const first = String(guestFirst || '').trim();
  const last = String(guestLast || '').trim();
  if (language === 'ja') {
    if (!last) return '';
    return last.endsWith('様') ? last : `${last}様`;
  }
  return first;
}

function pickLocalizedVar(
  propVars: Record<string, string | number>,
  prefix: string,
  language: MessageLang
): string {
  const candidates = [`${prefix}_${language}`, `${prefix}_en`];
  if (language === 'zh-TW') candidates.splice(1, 0, `${prefix}_zh-CN`);
  if (language === 'zh-CN') candidates.splice(1, 0, `${prefix}_zh-TW`);
  for (const key of candidates) {
    const v = propVars[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  return '';
}

export function renderTemplateBody(
  templateBody: string,
  vars: Record<string, string | number | null | undefined>
): { rendered: string; unresolved: string[] } {
  // 1. Evaluate {{#if key}}...{{/if}} conditional blocks
  const withConditionals = templateBody.replace(
    /\{\{#if\s+([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_m, key: string, inner: string) => {
      const val = vars[key];
      return val !== undefined && val !== null && String(val).trim() !== '' ? inner : '';
    }
  );

  // 2. Replace {{variable_name}} placeholders
  const unresolved: string[] = [];
  const rendered = withConditionals.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    const val = vars[key];
    if (val === undefined || val === null || String(val).trim() === '') {
      if (!unresolved.includes(key)) unresolved.push(key);
      return match;
    }
    return String(val);
  });
  return { rendered, unresolved };
}

export { formatTemplateDisplayName, unitShortSuffix } from '../template-naming';

export const DEFAULT_ID_EMAIL = 'id@hokkaidoseasons.com';

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const JA_WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const ZHTW_WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const ZHCN_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/**
 * Formats an ISO YYYY-MM-DD date into a warm, human-friendly date string localized for guests.
 * e.g. EN: "18 Dec 2026 (Fri)", JA: "2026年12月18日（金）", ZH-TW: "2026年12月18日（週五）", ZH-CN: "2026年12月18日（周五）".
 */
export function formatGuestDate(isoDate: string | null | undefined, language: MessageLang = 'en'): string {
  const raw = String(isoDate || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) return raw;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dt.getTime())) return raw;
  const dow = dt.getUTCDay();
  if (language === 'ja') return `${y}年${m}月${d}日（${JA_WEEKDAYS[dow]}）`;
  if (language === 'zh-TW') return `${y}年${m}月${d}日（${ZHTW_WEEKDAYS[dow]}）`;
  if (language === 'zh-CN') return `${y}年${m}月${d}日（${ZHCN_WEEKDAYS[dow]}）`;
  return `${d} ${EN_MONTHS[m - 1]} ${y} (${EN_WEEKDAYS[dow]})`;
}

import { ensureCheckinTokenForReservation } from './checkin';
import { isCheckinCryptoConfigured } from './checkin-crypto';

export function buildReservationTemplateVars(
  property: PropertyRecord,
  reservation: {
    id?: number;
    status?: string;
    guest_first: string;
    guest_last: string;
    checkin: string;
    checkout: string;
    nights: number;
    reservation_no: string;
    ota: string;
    adults: number;
    children: number;
  },
  language: MessageLang = 'en',
  options?: { db?: DatabaseSync }
): Record<string, string | number> {
  let propVars: Record<string, string | number> = {};
  try {
    propVars = JSON.parse(property.variables_json || '{}');
  } catch {
    propVars = {};
  }

  const displayPropName =
    language === 'ja'
      ? String(propVars.property_display_name_ja || property.name_ja || property.name_en)
      : String(propVars.property_name || property.name_en);

  let checkinUrl = '';
  let checkinCode = '';
  if (
    options?.db &&
    typeof reservation.id === 'number' &&
    reservation.status === 'confirmed' &&
    isCheckinCryptoConfigured()
  ) {
    try {
      const tokenInfo = ensureCheckinTokenForReservation(options.db, reservation.id);
      if (tokenInfo) {
        checkinUrl = `${tokenInfo.checkinUrl}?lang=${encodeURIComponent(language)}`;
        checkinCode = tokenInfo.shortCode;
      }
    } catch {
      checkinUrl = '';
      checkinCode = '';
    }
  }

  return {
    ...propVars,
    id_email: String(propVars.id_email || DEFAULT_ID_EMAIL),
    property_code: property.code,
    property_name: displayPropName,
    property_name_ja: String(propVars.property_display_name_ja || property.name_ja),
    region: property.region,
    checkin_time: property.checkin_time,
    checkout_time: property.checkout_time,
    guest_first: reservation.guest_first,
    guest_last: reservation.guest_last,
    guest_name: [reservation.guest_first, reservation.guest_last].filter(Boolean).join(' '),
    guest_display_name: computeGuestDisplayName(reservation.guest_first, reservation.guest_last, language),
    access_instruction: pickLocalizedVar(propVars, 'access_key', language),
    checkout_instruction: pickLocalizedVar(propVars, 'co_key', language),
    parking_instruction: pickLocalizedVar(propVars, 'parking', language),
    checkin_date: formatGuestDate(reservation.checkin, language),
    checkout_date: formatGuestDate(reservation.checkout, language),
    nights: reservation.nights,
    reservation_no: reservation.reservation_no,
    ota: reservation.ota,
    guests: reservation.adults + reservation.children,
    checkin_url: checkinUrl,
    checkin_code: checkinCode,
  };
}

export function upsertTemplate(
  db: DatabaseSync,
  input: {
    scope: 'global' | 'property';
    propertyId: number | null;
    templateKey: TemplateKey;
    language: MessageLang;
    timingRule: string;
    body: string;
  },
  actorEmail: string
): TemplateRecord {
  const syntaxError = validateTemplateSyntax(input.body);
  if (syntaxError) {
    throw new Error(syntaxError);
  }

  const now = new Date().toISOString();
  const propId = input.scope === 'global' ? null : input.propertyId;
  if (input.scope === 'property' && !propId) {
    throw new Error('propertyId is required for property-scoped templates');
  }

  const existing = db
    .prepare(
      `SELECT * FROM templates
       WHERE scope = ? AND COALESCE(property_id, 0) = COALESCE(?, 0)
         AND template_key = ? AND language = ?`
    )
    .get(input.scope, propId, input.templateKey, input.language) as TemplateRecord | undefined;

  if (existing) {
    db.prepare(
      `UPDATE templates
       SET timing_rule = ?, body = ?, version = version + 1, updated_by = ?, updated_at = ?
       WHERE id = ?`
    ).run(input.timingRule, input.body, actorEmail, now, existing.id);

    const updated = db.prepare('SELECT * FROM templates WHERE id = ?').get(existing.id) as unknown as TemplateRecord;
    recordAudit(db, actorEmail, 'update_template', 'template', existing.id, existing, updated);
    return updated;
  }

  const res = db
    .prepare(
      `INSERT INTO templates (scope, property_id, template_key, language, timing_rule, body, version, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(input.scope, propId, input.templateKey, input.language, input.timingRule, input.body, actorEmail, now);

  const created = db.prepare('SELECT * FROM templates WHERE id = ?').get(Number(res.lastInsertRowid)) as unknown as TemplateRecord;
  recordAudit(db, actorEmail, 'create_template', 'template', created.id, null, created);
  return created;
}

export function deletePropertyTemplateOverride(
  db: DatabaseSync,
  propertyId: number,
  templateKey: TemplateKey,
  language: MessageLang | 'all',
  actorEmail: string
): boolean {
  if (language === 'all') {
    const existingRows = db
      .prepare(
        `SELECT * FROM templates
         WHERE scope = 'property' AND property_id = ? AND template_key = ?`
      )
      .all(propertyId, templateKey) as unknown as TemplateRecord[];
    if (existingRows.length === 0) return false;
    db.prepare(
      `DELETE FROM templates
       WHERE scope = 'property' AND property_id = ? AND template_key = ?`
    ).run(propertyId, templateKey);
    for (const row of existingRows) {
      recordAudit(db, actorEmail, 'revert_template_override', 'template', row.id, row, null);
    }
    return true;
  }

  const existing = db
    .prepare(
      `SELECT * FROM templates
       WHERE scope = 'property' AND property_id = ? AND template_key = ? AND language = ?`
    )
    .get(propertyId, templateKey, language) as TemplateRecord | undefined;

  if (!existing) return false;
  db.prepare('DELETE FROM templates WHERE id = ?').run(existing.id);
  recordAudit(db, actorEmail, 'revert_template_override', 'template', existing.id, existing, null);
  return true;
}
