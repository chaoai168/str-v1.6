import type { DatabaseSync } from 'node:sqlite';
import type { AiDraftJobInfo, JobRecord, MessageLang, UserSessionInfo } from '../types';
import { generateGuestReplyDraft } from './ai';
type AiDraftResult = Awaited<ReturnType<typeof generateGuestReplyDraft>>;
import {
  completeJob,
  createJob,
  expireStaleAiDraftJobs,
  markJobRunning,
  toAiDraftJobInfo,
} from './jobs';
import { getActiveFaqsForAi, getActiveKbForProperty } from './kb';
import { getReservationDetail, saveReservationDraft } from './reservations';
import { readSettings } from './settings';

const MAX_CONCURRENT_AI_DRAFTS = 2;

interface QueuedTask {
  run: () => Promise<void>;
}

const globalForAiQueue = globalThis as unknown as {
  __strAiDraftQueue?: {
    running: number;
    pending: QueuedTask[];
  };
};

function getAiQueue() {
  if (!globalForAiQueue.__strAiDraftQueue) {
    globalForAiQueue.__strAiDraftQueue = { running: 0, pending: [] };
  }
  return globalForAiQueue.__strAiDraftQueue;
}

function drainAiQueue(): void {
  const q = getAiQueue();
  while (q.running < MAX_CONCURRENT_AI_DRAFTS && q.pending.length > 0) {
    const task = q.pending.shift()!;
    q.running += 1;
    void task
      .run()
      .catch(() => {
        // Never allow an unhandled rejection from background AI workers
      })
      .finally(() => {
        q.running = Math.max(0, q.running - 1);
        drainAiQueue();
      });
  }
}

export interface EnqueueAiDraftResult {
  job: AiDraftJobInfo;
  deduplicated: boolean;
  completionPromise: Promise<AiDraftResult | null>;
}

/**
 * Registers an AI draft job durably in SQLite and dispatches generation in the background
 * with per-reservation deduplication and VM-safe concurrency capping (max 2 parallel workers).
 * Returns immediately so switching tabs, locking a phone, or refreshing never drops the draft.
 */
export function enqueueReservationAiDraft(
  db: DatabaseSync,
  user: UserSessionInfo,
  reservationId: number,
  input: {
    language?: MessageLang;
    instruction?: string;
  },
  deps?: {
    generator?: typeof generateGuestReplyDraft;
  }
): EnqueueAiDraftResult | null {
  const detail = getReservationDetail(db, user, reservationId);
  if (!detail) return null;

  expireStaleAiDraftJobs(db);

  // Deduplicate if an AI draft is already queued or running for this exact reservation
  const existing = db
    .prepare(
      `SELECT * FROM jobs
       WHERE action = 'ai_draft'
         AND reservation_id = ?
         AND status IN ('queued', 'running')
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .get(reservationId) as JobRecord | undefined;

  if (existing) {
    return {
      job: toAiDraftJobInfo(existing),
      deduplicated: true,
      completionPromise: Promise.resolve(null),
    };
  }

  const settings = readSettings(db);
  const kbEntries = getActiveKbForProperty(db, detail.reservation.property_id, detail.reservation.region);
  const targetLang = input.language || detail.reservation.guest_lang || 'en';
  const faqs = getActiveFaqsForAi(db, detail.reservation.property_id, targetLang);
  const propRow = db
    .prepare('SELECT variables_json, checkin_time, checkout_time FROM properties WHERE id = ?')
    .get(detail.reservation.property_id) as
    | { variables_json: string; checkin_time?: string; checkout_time?: string }
    | undefined;

  let brandPropertyName = detail.reservation.property_name_en;
  let propertyVariables: Record<string, string> = {};
  try {
    const parsedVars = JSON.parse(propRow?.variables_json || '{}') as Record<string, string>;
    propertyVariables = parsedVars;
    if (parsedVars.property_name?.trim()) brandPropertyName = parsedVars.property_name.trim();
  } catch {
    // fallback to name_en
  }

  const trimmedInstruction = typeof input.instruction === 'string' ? input.instruction.trim() : '';
  if (trimmedInstruction) {
    saveReservationDraft(db, user, reservationId, {
      templateKey: 'AI_Instr',
      origin: 'manual',
      language: targetLang,
      body: trimmedInstruction,
    });
  }

  const { job } = createJob(db, {
    lane: 'fast',
    action: 'ai_draft',
    targetLabel: `${detail.reservation.property_code} · ${detail.reservation.guest_first}`,
    reservationId,
    propertyId: detail.reservation.property_id,
    createdBy: user.email,
  });

  const generator = deps?.generator ?? generateGuestReplyDraft;
  let resolveCompletion!: (val: AiDraftResult | null) => void;
  const completionPromise = new Promise<AiDraftResult | null>((resolve) => {
    resolveCompletion = resolve;
  });

  const q = getAiQueue();
  q.pending.push({
    run: async () => {
      try {
        markJobRunning(db, job.id);
        const result = await generator({
          propertyCode: detail.reservation.property_code,
          propertyName: brandPropertyName,
          propertyNameJa: detail.reservation.property_name_ja,
          checkin: detail.reservation.checkin,
          checkout: detail.reservation.checkout,
          nights: detail.reservation.nights,
          adults: detail.reservation.adults,
          children: detail.reservation.children,
          actTtl: (detail.reservation as { act_ttl?: number | null }).act_ttl ?? null,
          status: detail.reservation.status,
          ota: detail.reservation.ota,
          checkinTime: propRow?.checkin_time || '15:00',
          checkoutTime: propRow?.checkout_time || '10:00',
          propertyVariables,
          guestFirst: detail.reservation.guest_first,
          guestLast: detail.reservation.guest_last,
          language: targetLang,
          instruction: trimmedInstruction || undefined,
          thread: detail.messages,
          kbEntries,
          faqs,
          model: settings.ai_model_fast,
          effort: settings.ai_effort,
          allowFallback: true,
        });

        saveReservationDraft(db, user, reservationId, {
          templateKey: 'AI_Draft',
          origin: 'ai',
          language: targetLang,
          body: result.draft,
          bodyJa: result.draftJa,
        });

        completeJob(db, job.id, {
          status: 'completed',
          summary: `Drafted via ${result.model} (${result.effort}, ${result.provider}) using ${result.usedKbIds.length} KB facts.`,
          detail: {
            provider: result.provider,
            model: result.model,
            effort: result.effort,
            usedKbIds: result.usedKbIds,
            hasInstruction: Boolean(trimmedInstruction),
            warning: result.warning,
          },
        });
        resolveCompletion(result);
      } catch (err) {
        try {
          completeJob(db, job.id, {
            status: 'failed',
            errorMessage: err instanceof Error ? err.message : 'AI draft failed',
          });
        } catch {
          // DB may already be closed in tests
        }
        resolveCompletion(null);
      }
    },
  });

  setImmediate(() => drainAiQueue());

  return {
    job: toAiDraftJobInfo(job),
    deduplicated: false,
    completionPromise,
  };
}
