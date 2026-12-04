import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import type { SendMode } from '../types';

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
  ai_model_fast: 'gemini-2.5-flash',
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
};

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
        merged[row.key] = JSON.parse(row.value_json);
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
    stmt.run(key, JSON.stringify(v), DESCRIPTIONS[key], actorEmail, now);
  }

  const after = readSettings(db);
  recordAudit(db, actorEmail, 'update_settings', 'settings', 'global', before, after);
  return after;
}
