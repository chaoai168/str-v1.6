import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import {
  TEMPLATE_KEYS,
  type PropertyAvailabilityRule,
  type PropertyAvailabilityRulesMap,
  type PropertyMessageDefault,
  type PropertyMessageDefaultsMap,
  type SendMode,
  type TemplateKey,
} from '../types';
import { emitAppEvent } from './events';

export type AiEffort = 'low' | 'medium' | 'high';

export interface AppSettings {
  write_on: boolean;
  pricing_write_on: boolean;
  send_mode: SendMode;
  ai_provider: 'gemini-cli';
  ai_model_fast: string;
  ai_model_pro: string;
  ai_effort: AiEffort;
  sync_min: number;
  poll_min: number;
  pricing_collect_hours: number;
  pricing_collect_time: string;
  pricing_collect_tz: 'JST' | 'AEST' | 'AEDT' | 'UTC';
  due_warning_hours: number;
  enq_retire_hours: number;
  auto_translate_ja: boolean;
  kb_auto_learn: boolean;
  sheet_mirror_enabled: boolean;
  sheet_mirror_instant: boolean;
  sheet_mirror_spreadsheet_id: string;
  ssd_limit_mb: number;
  disk_alert_gb: number;
  property_message_defaults: PropertyMessageDefaultsMap;
  property_availability_rules: PropertyAvailabilityRulesMap;
}

export const ALLOWED_AI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-3.8-flash',
  'claude-sonnet-5.5',
  'claude-opus-5.5',
  'gemini-3.1-pro-preview',
  'gemini-3-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
] as const;
export const ALLOWED_AI_EFFORTS: AiEffort[] = ['low', 'medium', 'high'];
export const ALLOWED_COMP_TIMEZONES = ['JST', 'AEST', 'AEDT', 'UTC'] as const;

export const DEFAULT_SETTINGS: AppSettings = {
  write_on: false,
  pricing_write_on: false,
  send_mode: 'SHADOW_SAFE',
  ai_provider: 'gemini-cli',
  ai_model_fast: 'gemini-4-neon',
  ai_model_pro: 'gemini-4-neon',
  ai_effort: 'medium',
  sync_min: 10,
  poll_min: 3,
  pricing_collect_hours: 24,
  pricing_collect_time: '01:00',
  pricing_collect_tz: 'JST',
  due_warning_hours: 12,
  enq_retire_hours: 168,
  auto_translate_ja: true,
  kb_auto_learn: true,
  sheet_mirror_enabled: true,
  sheet_mirror_instant: true,
  sheet_mirror_spreadsheet_id: '1D64F9-JiSecPqgdzoZ21ZVsb5YS9RxXUorQ7uAdUDjQ',
  ssd_limit_mb: 500,
  disk_alert_gb: 5,
  property_message_defaults: {},
  property_availability_rules: {},
};

const DESCRIPTIONS: Record<keyof AppSettings, string> = {
  write_on: 'Master switch allowing live Beds24 message delivery.',
  pricing_write_on: 'Master switch allowing live Beds24 daily price uploads (OFF = Safe Preview mode).',
  send_mode: 'SHADOW_SAFE blocks live delivery; LIVE_MANUAL sends only after explicit click.',
  ai_provider: 'Local Gemini CLI using existing Gemini Pro subscription.',
  ai_model_fast: 'Gemini model for guest reply drafts and quick tasks.',
  ai_model_pro: 'AI model for Pricing review and Reports/Review analysis.',
  ai_effort: 'Reasoning effort level (low, medium, high).',
  sync_min: 'Reservation download interval in minutes (5–120).',
  poll_min: 'Guest message fetch interval in minutes (2–60).',
  pricing_collect_hours: 'Target competitor quote refresh cadence in hours (6–168).',
  pricing_collect_time: 'Scheduled start time (HH:mm) for automatic competitor refresh.',
  pricing_collect_tz: 'Timezone for scheduled competitor refresh (JST, AEST, AEDT, UTC).',
  due_warning_hours: 'Hours before a stage is due to show Amber warning (1–72).',
  enq_retire_hours: 'Hours without guest message/action before retiring an enquiry from console (12–720; default 168 = 7d).',
  auto_translate_ja: 'Translate incoming non-Japanese guest messages for JA managers.',
  kb_auto_learn: 'Propose Knowledge Base updates from manual host replies.',
  sheet_mirror_enabled: 'Mirror database state read-only to Google Sheets.',
  sheet_mirror_instant: 'Push mirror updates automatically when local changes occur.',
  sheet_mirror_spreadsheet_id: 'Target Google Spreadsheet ID for read-only mirror.',
  ssd_limit_mb: 'Max Mac SSD budget (MB) for DB, backups, and exports (100–5000).',
  disk_alert_gb: 'Warn when Mac SSD free space drops below this GB threshold.',
  property_message_defaults: 'Per-property default Skip rules for staged messages and default RNR for guest messages.',
  property_availability_rules: 'Per-property rolling availability window (days) and roll-in nightly price (JPY) for Beds24 inventory control.',
};

const TEMPLATE_KEY_SET = new Set<string>(TEMPLATE_KEYS);

export const AVAILABILITY_MAX_HORIZON_DAYS = 730;
export const AVAILABILITY_MIN_PRICE_JPY = 1000;
export const AVAILABILITY_MAX_PRICE_JPY = 2_000_000;

export function normalizePropertyAvailabilityRules(raw: unknown): PropertyAvailabilityRulesMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: PropertyAvailabilityRulesMap = {};
  for (const [code, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanCode = code.trim();
    if (!cleanCode || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const obj = val as Partial<PropertyAvailabilityRule>;
    const rawWindow = Number(obj.windowDays);
    const windowDays = Number.isFinite(rawWindow)
      ? Math.max(1, Math.min(AVAILABILITY_MAX_HORIZON_DAYS, Math.round(rawWindow)))
      : 180;
    const rawPrice = Number(obj.rollInPriceJpy);
    const rollInPriceJpy =
      Number.isFinite(rawPrice) && rawPrice > 0
        ? Math.max(0, Math.min(AVAILABILITY_MAX_PRICE_JPY, Math.round(rawPrice)))
        : 0;
    out[cleanCode] = {
      enabled: obj.enabled === true,
      windowDays,
      rollInPriceJpy,
      lastAppliedDateJst: typeof obj.lastAppliedDateJst === 'string' ? obj.lastAppliedDateJst : null,
      lastAppliedAt: typeof obj.lastAppliedAt === 'string' ? obj.lastAppliedAt : null,
      lastResult: typeof obj.lastResult === 'string' ? obj.lastResult : null,
      lastError: typeof obj.lastError === 'string' ? obj.lastError : null,
    };
  }
  return out;
}

export function normalizePropertyMessageDefaults(raw: unknown): PropertyMessageDefaultsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: PropertyMessageDefaultsMap = {};
  for (const [code, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanCode = code.trim();
    if (!cleanCode || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const obj = val as { skipStages?: unknown; defaultRnr?: unknown };
    const skipStages: Partial<Record<TemplateKey, boolean>> = {};
    if (obj.skipStages && typeof obj.skipStages === 'object' && !Array.isArray(obj.skipStages)) {
      for (const [k, v] of Object.entries(obj.skipStages as Record<string, unknown>)) {
        if (TEMPLATE_KEY_SET.has(k) && v === true) {
          skipStages[k as TemplateKey] = true;
        }
      }
    }
    const defaultRnr = obj.defaultRnr === true;
    if (defaultRnr || Object.keys(skipStages).length > 0) {
      out[cleanCode] = { skipStages, defaultRnr };
    }
  }
  return out;
}

export function getPropertyMessageDefault(
  settingsOrMap: Pick<AppSettings, 'property_message_defaults'> | PropertyMessageDefaultsMap | null | undefined,
  propertyCode: string | null | undefined
): PropertyMessageDefault {
  if (!propertyCode || !settingsOrMap) return { skipStages: {}, defaultRnr: false };
  const map =
    'property_message_defaults' in settingsOrMap
      ? (settingsOrMap.property_message_defaults as PropertyMessageDefaultsMap | undefined)
      : (settingsOrMap as PropertyMessageDefaultsMap);
  const entry = map?.[propertyCode];
  if (!entry) return { skipStages: {}, defaultRnr: false };
  return {
    skipStages: entry.skipStages || {},
    defaultRnr: entry.defaultRnr === true,
  };
}

export function getDefaultRnrPropertyIds(db: DatabaseSync): Set<number> {
  const settings = readSettings(db);
  const rnrCodes = Object.entries(settings.property_message_defaults || {})
    .filter(([, cfg]) => cfg?.defaultRnr === true)
    .map(([code]) => code);
  if (rnrCodes.length === 0) return new Set();
  const ph = rnrCodes.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id FROM properties WHERE code IN (${ph})`).all(...rnrCodes) as Array<{ id: number }>;
  return new Set(rows.map((r) => r.id));
}

export function validateSettingsPatch(patch: Partial<AppSettings>): void {
  if (patch.send_mode !== undefined && !['SHADOW_SAFE', 'LIVE_MANUAL', 'LIVE_AUTO'].includes(patch.send_mode)) {
    throw new Error('Delivery Mode must be SHADOW_SAFE, LIVE_MANUAL, or LIVE_AUTO.');
  }
  if (patch.write_on !== undefined && typeof patch.write_on !== 'boolean') {
    throw new Error('Allow Sending must be true or false.');
  }
  if (patch.pricing_write_on !== undefined && typeof patch.pricing_write_on !== 'boolean') {
    throw new Error('Allow Live Pricing Upload must be true or false.');
  }
  if (patch.pricing_collect_hours !== undefined) {
    const n = Number(patch.pricing_collect_hours);
    if (!Number.isInteger(n) || n < 6 || n > 168) {
      throw new Error('Competitor Refresh Interval must be between 6 and 168 hours.');
    }
  }
  if (patch.pricing_collect_time !== undefined) {
    if (typeof patch.pricing_collect_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(patch.pricing_collect_time)) {
      throw new Error('Comp Update Time must be in HH:mm format (e.g. 01:00).');
    }
  }
  if (
    patch.pricing_collect_tz !== undefined &&
    !(ALLOWED_COMP_TIMEZONES as readonly string[]).includes(patch.pricing_collect_tz)
  ) {
    throw new Error(`Comp Timezone must be one of: ${ALLOWED_COMP_TIMEZONES.join(', ')}`);
  }
  if (
    patch.ai_model_fast !== undefined &&
    !(ALLOWED_AI_MODELS as readonly string[]).includes(patch.ai_model_fast)
  ) {
    throw new Error(`AI Draft Model must be one of: ${ALLOWED_AI_MODELS.join(', ')}`);
  }
  if (
    patch.ai_model_pro !== undefined &&
    !(ALLOWED_AI_MODELS as readonly string[]).includes(patch.ai_model_pro)
  ) {
    throw new Error(`Price / Review AI Model must be one of: ${ALLOWED_AI_MODELS.join(', ')}`);
  }
  if (patch.ai_effort !== undefined && !ALLOWED_AI_EFFORTS.includes(patch.ai_effort)) {
    throw new Error('AI Reasoning must be low, medium, or high.');
  }
  if (patch.sync_min !== undefined) {
    const n = Number(patch.sync_min);
    if (!Number.isInteger(n) || n < 5 || n > 120) {
      throw new Error('Booking Sync Interval must be a whole number between 5 and 120 minutes.');
    }
  }
  if (patch.poll_min !== undefined) {
    const n = Number(patch.poll_min);
    if (!Number.isInteger(n) || n < 2 || n > 60) {
      throw new Error('Message Poll Interval must be a whole number between 2 and 60 minutes.');
    }
  }
  if (patch.due_warning_hours !== undefined) {
    const n = Number(patch.due_warning_hours);
    if (!Number.isInteger(n) || n < 1 || n > 72) {
      throw new Error('Due Warning Window must be between 1 and 72 hours.');
    }
  }
  if (patch.enq_retire_hours !== undefined) {
    const n = Number(patch.enq_retire_hours);
    if (!Number.isInteger(n) || n < 12 || n > 720) {
      throw new Error('Enquiry Auto-Retire must be between 12 and 720 hours.');
    }
  }
  if (patch.ssd_limit_mb !== undefined) {
    const n = Number(patch.ssd_limit_mb);
    if (!Number.isInteger(n) || n < 100 || n > 5000) {
      throw new Error('App SSD Limit must be between 100 MB and 5000 MB.');
    }
  }
  if (patch.property_message_defaults !== undefined) {
    if (
      !patch.property_message_defaults ||
      typeof patch.property_message_defaults !== 'object' ||
      Array.isArray(patch.property_message_defaults)
    ) {
      throw new Error('Invalid property_message_defaults format.');
    }
  }
  if (patch.property_availability_rules !== undefined) {
    if (
      !patch.property_availability_rules ||
      typeof patch.property_availability_rules !== 'object' ||
      Array.isArray(patch.property_availability_rules)
    ) {
      throw new Error('Invalid property_availability_rules format.');
    }
  }
}

export function readSettings(db: DatabaseSync): AppSettings {
  const rows = db.prepare('SELECT key, value_json FROM settings').all() as Array<{
    key: string;
    value_json: string;
  }>;
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row.key in DEFAULT_SETTINGS) {
      try {
        const parsed = JSON.parse(row.value_json);
        merged[row.key] =
          row.key === 'property_message_defaults'
            ? normalizePropertyMessageDefaults(parsed)
            : row.key === 'property_availability_rules'
              ? normalizePropertyAvailabilityRules(parsed)
              : parsed;
      } catch {
        // keep default
      }
    }
  }
  return merged as unknown as AppSettings;
}

export function updateSettings(
  db: DatabaseSync,
  patch: Partial<AppSettings>,
  actorEmail: string
): AppSettings {
  validateSettingsPatch(patch);
  const before = readSettings(db);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO settings (key, value_json, description, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  );

  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS) || v === undefined) continue;
    const key = k as keyof AppSettings;
    const valueToSave =
      key === 'property_message_defaults'
        ? normalizePropertyMessageDefaults(v)
        : key === 'property_availability_rules'
          ? normalizePropertyAvailabilityRules(v)
          : v;
    stmt.run(key, JSON.stringify(valueToSave), DESCRIPTIONS[key], actorEmail, now);
  }

  const after = readSettings(db);
  recordAudit(db, actorEmail, 'update_settings', 'settings', 'global', before, after);
  return after;
}

/**
 * Updates per-property rolling availability window and roll-in price settings.
 */
export function updatePropertyAvailabilityRules(
  db: DatabaseSync,
  updates: Record<string, Partial<Pick<PropertyAvailabilityRule, 'enabled' | 'windowDays' | 'rollInPriceJpy'>>>,
  actorEmail: string
): PropertyAvailabilityRulesMap {
  const beforeMap = readSettings(db).property_availability_rules || {};
  const mergedRaw: PropertyAvailabilityRulesMap = {};
  for (const [code, cfg] of Object.entries(beforeMap)) {
    mergedRaw[code] = { ...cfg };
  }

  for (const [rawCode, patch] of Object.entries(updates || {})) {
    const code = rawCode.trim();
    if (!code || !patch || typeof patch !== 'object') continue;
    const prev: PropertyAvailabilityRule = mergedRaw[code] || {
      enabled: false,
      windowDays: 180,
      rollInPriceJpy: 0,
      lastAppliedDateJst: null,
      lastAppliedAt: null,
      lastResult: null,
      lastError: null,
    };

    const nextWindowDays =
      patch.windowDays !== undefined ? Math.round(Number(patch.windowDays)) : prev.windowDays;
    if (!Number.isFinite(nextWindowDays) || nextWindowDays < 1 || nextWindowDays > AVAILABILITY_MAX_HORIZON_DAYS) {
      throw new Error(`Availability window must be between 1 and ${AVAILABILITY_MAX_HORIZON_DAYS} days.`);
    }

    const nextRollInPrice =
      patch.rollInPriceJpy !== undefined ? Math.round(Number(patch.rollInPriceJpy)) : prev.rollInPriceJpy;
    if (!Number.isFinite(nextRollInPrice) || nextRollInPrice < 0 || nextRollInPrice > AVAILABILITY_MAX_PRICE_JPY) {
      throw new Error(`Roll-in price must be between ¥0 and ¥${AVAILABILITY_MAX_PRICE_JPY.toLocaleString('en-US')}.`);
    }

    const nextEnabled = patch.enabled !== undefined ? patch.enabled === true : prev.enabled;
    if (nextEnabled && nextRollInPrice < AVAILABILITY_MIN_PRICE_JPY) {
      throw new Error(`Set a roll-in price of at least ¥${AVAILABILITY_MIN_PRICE_JPY.toLocaleString('en-US')} before enabling.`);
    }

    mergedRaw[code] = {
      ...prev,
      enabled: nextEnabled,
      windowDays: nextWindowDays,
      rollInPriceJpy: nextRollInPrice,
      lastError: patch.enabled === false ? null : prev.lastError ?? null,
    };
  }

  const nextMap = normalizePropertyAvailabilityRules(mergedRaw);
  updateSettings(db, { property_availability_rules: nextMap }, actorEmail);
  return nextMap;
}

/**
 * Updates per-property default Skip/RNR settings and immediately reconciles active stays
 * for any property whose `defaultRnr` flag changed, keeping toggles instantly testable and reversible.
 */
export function updatePropertyMessageDefaults(
  db: DatabaseSync,
  updates: Record<string, { skipStages?: Partial<Record<TemplateKey, boolean>>; defaultRnr?: boolean }>,
  actorEmail: string
): { propertyMessageDefaults: PropertyMessageDefaultsMap; updatedReservations: number } {
  const beforeMap = readSettings(db).property_message_defaults || {};
  const mergedRaw: Record<string, PropertyMessageDefault> = {};
  for (const [code, cfg] of Object.entries(beforeMap)) {
    mergedRaw[code] = { skipStages: { ...(cfg.skipStages || {}) }, defaultRnr: cfg.defaultRnr === true };
  }

  const rnrChanged: Array<{ code: string; enabled: boolean }> = [];
  for (const [rawCode, patch] of Object.entries(updates || {})) {
    const code = rawCode.trim();
    if (!code || !patch || typeof patch !== 'object') continue;
    const prev = mergedRaw[code] || { skipStages: {}, defaultRnr: false };
    const nextSkip: Partial<Record<TemplateKey, boolean>> = { ...prev.skipStages };
    if (patch.skipStages && typeof patch.skipStages === 'object') {
      for (const [k, v] of Object.entries(patch.skipStages)) {
        if (!TEMPLATE_KEY_SET.has(k)) continue;
        if (v === true) nextSkip[k as TemplateKey] = true;
        else delete nextSkip[k as TemplateKey];
      }
    }
    const nextRnr = patch.defaultRnr !== undefined ? patch.defaultRnr === true : prev.defaultRnr;
    if (nextRnr !== prev.defaultRnr) {
      rnrChanged.push({ code, enabled: nextRnr });
    }
    mergedRaw[code] = { skipStages: nextSkip, defaultRnr: nextRnr };
  }

  const nextMap = normalizePropertyMessageDefaults(mergedRaw);
  updateSettings(db, { property_message_defaults: nextMap }, actorEmail);

  let updatedReservations = 0;
  if (rnrChanged.length > 0) {
    const findProp = db.prepare('SELECT id FROM properties WHERE code = ?');
    const enableRnr = db.prepare(
      `UPDATE reservations
       SET reply_not_required = 1, needs_reply = 0
       WHERE property_id = ? AND status IN ('confirmed', 'enquiry') AND retired_at IS NULL`
    );
    const disableRnr = db.prepare(
      `UPDATE reservations
       SET reply_not_required = 0,
           needs_reply = CASE
             WHEN (
               SELECT direction FROM messages m
               WHERE m.reservation_id = reservations.id
               ORDER BY m.sent_at DESC, m.id DESC LIMIT 1
             ) = 'guest' THEN 1
             ELSE 0
           END
       WHERE property_id = ? AND status IN ('confirmed', 'enquiry') AND retired_at IS NULL`
    );

    db.exec('BEGIN');
    try {
      for (const item of rnrChanged) {
        const prop = findProp.get(item.code) as { id: number } | undefined;
        if (!prop) continue;
        const res = item.enabled ? enableRnr.run(prop.id) : disableRnr.run(prop.id);
        updatedReservations += Number(res.changes || 0);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  emitAppEvent({ type: 'reservation_updated' });
  return { propertyMessageDefaults: nextMap, updatedReservations };
}
