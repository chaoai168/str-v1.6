export type UiLang = 'en' | 'ja';
export type MessageLang = 'en' | 'ja' | 'zh-TW' | 'zh-CN';
export type UserRole = 'owner' | 'manager' | 'cleaner';
export type ReservationStatus = 'confirmed' | 'enquiry' | 'cancelled' | 'archived';
export type CleanStatus = 'N_Send' | 'Schd' | 'Skip' | 'Done';
export type StageState = 'N_Send' | 'Queued' | 'Draft' | 'Hold' | 'Skip' | 'Y_Sent' | 'Check' | 'Failed';
export type DraftOrigin = 'template' | 'ai' | 'manual';
export type DraftState = 'draft' | 'sending' | 'sent' | 'failed' | 'check';
export type JobLane = 'fast' | 'normal' | 'slow';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'check';
export type KbScope = 'global' | 'region' | 'property';
export type SendMode = 'SHADOW_SAFE' | 'LIVE_MANUAL' | 'LIVE_AUTO';

export const TEMPLATE_KEYS = [
  'R_Cfm',
  'ID_Chk',
  'ID_Remind',
  'ID_Ok',
  'Chk_In',
  'Arr_Chk',
  'Mid_Stay',
  'Chk_Out',
  'Review_ABB',
  'Review_BKG',
] as const;

export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export interface PropertyMessageDefault {
  skipStages: Partial<Record<TemplateKey, boolean>>;
  defaultRnr: boolean;
}

export type PropertyMessageDefaultsMap = Record<string, PropertyMessageDefault>;

export interface PropertyAvailabilityRule {
  enabled: boolean;
  windowDays: number;
  rollInPriceJpy: number;
  lastAppliedDateJst?: string | null;
  lastAppliedAt?: string | null;
  lastResult?: string | null;
  lastError?: string | null;
}

export type PropertyAvailabilityRulesMap = Record<string, PropertyAvailabilityRule>;

export const STAGE_KEYS = [
  'R_Cfm',
  'ID_Chk',
  'ID_Remind',
  'ID_Ok',
  'Chk_In',
  'Arr_Chk',
  'Mid_Stay',
  'Chk_Out',
  'Review',
] as const;

export type StageKey = (typeof STAGE_KEYS)[number];

export const CLEAN_VALUES: CleanStatus[] = ['N_Send', 'Schd', 'Skip', 'Done'];
export const MESSAGE_LANGS: MessageLang[] = ['en', 'ja', 'zh-TW', 'zh-CN'];

export const KB_CATEGORIES = [
  'checkin',
  'luggage',
  'parking',
  'wifi',
  'amenities',
  'house_rules',
  'checkout',
  'transit',
  'local',
  'policy',
  'conflict',
] as const;

export type KbCategory = (typeof KB_CATEGORIES)[number];

export interface PropertyRecord {
  id: number;
  code: string;
  name_en: string;
  name_ja: string;
  region: string;
  beds24_property_id: string | null;
  beds24_room_id: string | null;
  checkin_time: string;
  checkout_time: string;
  variables_json: string;
  specs_json?: string;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface UserSessionInfo {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  uiLang: UiLang;
  canPostPrices: boolean;
  allowedPropertyIds: number[];
}

export interface ReservationStageRecord {
  id: number;
  reservation_id: number;
  stage_key: StageKey;
  state: StageState;
  sent_at: string | null;
  updated_at: string;
  updated_by: string | null;
}

export interface ReservationSummary {
  id: number;
  beds24_ref: string;
  reservation_no: string;
  property_id: number;
  property_code: string;
  property_name_en: string;
  property_name_ja: string;
  region: string;
  status: ReservationStatus;
  ota: string;
  checkin: string;
  checkout: string;
  nights: number;
  guest_first: string;
  guest_last: string;
  guest_lang: MessageLang;
  adults: number;
  children: number;
  infants: number;
  payout: number | null;
  clean_status: CleanStatus;
  reply_not_required: number;
  needs_reply: number;
  manual_notes: string;
  last_message_at: string | null;
  last_message_preview: string | null;
  due_stage: StageKey | null;
  urgency_group: 'action' | 'staying' | 'upcoming' | 'enquiry' | 'checked_out';
  urgency_badge: string;
  ai_draft_status?: 'queued' | 'running' | 'failed' | null;
}

export interface AiDraftJobInfo {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  summary: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface MessageRecord {
  id: number;
  beds24_message_id: string | null;
  reservation_id: number;
  direction: 'guest' | 'host';
  source: string;
  sent_at: string;
  body_original: string;
  body_en: string | null;
  body_ja: string | null;
  source_lang: string | null;
  translation_status: 'none' | 'pending' | 'done' | 'failed';
}

export interface DraftRecord {
  id: number;
  reservation_id: number;
  template_key: string | null;
  origin: DraftOrigin;
  template_hash: string | null;
  language: MessageLang;
  body: string;
  body_ja: string | null;
  state: DraftState;
  idempotency_key: string | null;
  beds24_message_id: string | null;
  error_detail: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface TemplateRecord {
  id: number;
  scope: 'global' | 'property';
  property_id: number | null;
  template_key: TemplateKey;
  language: MessageLang;
  timing_rule: string;
  body: string;
  version: number;
  updated_by: string | null;
  updated_at: string;
}

export interface KbEntryRecord {
  id: number;
  scope: KbScope;
  region: string | null;
  property_id: number | null;
  property_code?: string | null;
  property_name?: string | null;
  category: KbCategory;
  question: string;
  answer_en: string;
  answer_ja: string | null;
  status: 'active' | 'archived';
  source_type: 'bootstrap' | 'guest_loop' | 'manual' | 'sheet_import' | 'verified_research';
  source_ref: string | null;
  needs_review?: number;
  review_note?: string | null;
  evidence_status?: string;
  record_code?: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface FaqTemplateRecord {
  id: number;
  property_id: number | null;
  property_code?: string | null;
  faq_key: string;
  title: string;
  language: MessageLang;
  body: string;
  needs_review: number;
  review_note: string | null;
  sort_order: number;
  updated_by: string | null;
  updated_at: string;
}

export interface KbProposalRecord {
  id: number;
  scope: KbScope;
  region: string | null;
  property_id: number | null;
  property_code?: string | null;
  property_name?: string | null;
  category: KbCategory;
  question: string;
  proposed_answer_en: string;
  proposed_answer_ja: string | null;
  source_reservation_id: number | null;
  source_message_id: number | null;
  target_kb_id: number | null;
  rationale: string;
  status: 'pending' | 'approved' | 'dismissed';
  created_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
}

export interface KbBootstrapQuestion {
  id: number;
  property_id: number | null;
  property_code?: string | null;
  scope: KbScope;
  topic: string;
  question: string;
  context_snippet: string | null;
  answer: string | null;
  status: 'pending' | 'answered' | 'skipped';
  created_at: string;
  answered_at: string | null;
}

export interface JobRecord {
  id: string;
  lane: JobLane;
  action: string;
  target_label: string;
  reservation_id: number | null;
  property_id: number | null;
  idempotency_key: string | null;
  status: JobStatus;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  summary: string | null;
  detail_json: string | null;
  error_message: string | null;
  dismissed_at: string | null;
  created_by: string | null;
  created_at: string;
}
