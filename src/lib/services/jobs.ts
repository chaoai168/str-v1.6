import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { JobLane, JobRecord, JobStatus, UserSessionInfo } from '../types';
import { emitAppEvent } from './events';

const globalForLocks = globalThis as unknown as {
  __strReservationChains?: Map<number, Promise<unknown>>;
};

function getReservationChains(): Map<number, Promise<unknown>> {
  if (!globalForLocks.__strReservationChains) {
    globalForLocks.__strReservationChains = new Map();
  }
  return globalForLocks.__strReservationChains;
}

/**
 * Serializes concurrent actions touching the same reservation so
 * Save -> Send -> Mark Sent always execute in deterministic order,
 * while different reservations run fully in parallel.
 */
export function runSerializedForReservation<T>(
  reservationId: number | null | undefined,
  fn: () => Promise<T>
): Promise<T> {
  if (!reservationId) return fn();
  const chains = getReservationChains();
  const prev = chains.get(reservationId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => fn());
  // Absorb rejection on the internal cleanup handle so Node 22+ never terminates with
  // UnhandledPromiseRejection while `next` still rejects normally to its caller.
  const tracked = next
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      if (chains.get(reservationId) === tracked) {
        chains.delete(reservationId);
      }
    });
  chains.set(reservationId, tracked);
  return next;
}

export interface CreateJobInput {
  lane: JobLane;
  action: string;
  targetLabel: string;
  reservationId?: number | null;
  propertyId?: number | null;
  idempotencyKey?: string | null;
  createdBy: string;
}

export function findJobByIdempotencyKey(db: DatabaseSync, key: string): JobRecord | null {
  const row = db.prepare('SELECT * FROM jobs WHERE idempotency_key = ?').get(key) as
    | JobRecord
    | undefined;
  return row ?? null;
}

export function createJob(db: DatabaseSync, input: CreateJobInput): { job: JobRecord; deduplicated: boolean } {
  if (input.idempotencyKey) {
    const existing = findJobByIdempotencyKey(db, input.idempotencyKey);
    if (existing) {
      return { job: existing, deduplicated: true };
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO jobs (id, lane, action, target_label, reservation_id, property_id, idempotency_key, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`
  ).run(
    id,
    input.lane,
    input.action,
    input.targetLabel,
    input.reservationId ?? null,
    input.propertyId ?? null,
    input.idempotencyKey ?? null,
    input.createdBy,
    now
  );

  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as unknown as JobRecord;
  emitAppEvent({
    type: 'job_updated',
    jobId: job.id,
    reservationId: job.reservation_id ?? undefined,
    propertyId: job.property_id ?? undefined,
  });
  return { job, deduplicated: false };
}

export function markJobRunning(db: DatabaseSync, jobId: string): void {
  const now = new Date().toISOString();
  db.prepare(`UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?`).run(now, jobId);
  const row = db
    .prepare('SELECT reservation_id, property_id FROM jobs WHERE id = ?')
    .get(jobId) as { reservation_id: number | null; property_id: number | null } | undefined;
  emitAppEvent({
    type: 'job_updated',
    jobId,
    reservationId: row?.reservation_id ?? undefined,
    propertyId: row?.property_id ?? undefined,
  });
}

export function completeJob(
  db: DatabaseSync,
  jobId: string,
  outcome: {
    status: Exclude<JobStatus, 'queued' | 'running'>;
    summary?: string;
    detail?: unknown;
    errorMessage?: string | null;
  }
): JobRecord {
  const existing = db.prepare('SELECT started_at, created_at, reservation_id, property_id FROM jobs WHERE id = ?').get(
    jobId
  ) as { started_at: string | null; created_at: string; reservation_id: number | null; property_id: number | null } | undefined;

  const now = new Date();
  const startedMs = Date.parse(existing?.started_at || existing?.created_at || now.toISOString());
  const durationMs = Math.max(0, now.getTime() - (Number.isFinite(startedMs) ? startedMs : now.getTime()));

  db.prepare(
    `UPDATE jobs
     SET status = ?, finished_at = ?, duration_ms = ?, summary = ?, detail_json = ?, error_message = ?
     WHERE id = ?`
  ).run(
    outcome.status,
    now.toISOString(),
    durationMs,
    outcome.summary ?? null,
    outcome.detail === undefined ? null : JSON.stringify(outcome.detail),
    outcome.errorMessage ?? null,
    jobId
  );

  const updated = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as unknown as JobRecord;
  emitAppEvent({
    type: 'job_updated',
    jobId,
    reservationId: updated.reservation_id ?? undefined,
    propertyId: updated.property_id ?? undefined,
  });
  return updated;
}

export function listVisibleJobs(
  db: DatabaseSync,
  user: UserSessionInfo,
  filter: 'all' | 'active' | 'failed' = 'all',
  limit = 100
): JobRecord[] {
  const where: string[] = ['dismissed_at IS NULL'];
  const params: Array<string | number> = [];

  if (filter === 'active') {
    where.push(`status IN ('queued', 'running')`);
  } else if (filter === 'failed') {
    where.push(`status IN ('failed', 'check')`);
  }

  if (user.role !== 'owner') {
    if (!user.allowedPropertyIds.length) return [];
    const placeholders = user.allowedPropertyIds.map(() => '?').join(',');
    where.push(`(property_id IN (${placeholders}) OR created_by = ?)`);
    params.push(...user.allowedPropertyIds, user.email);
  }

  params.push(limit);

  return db
    .prepare(
      `SELECT * FROM jobs
       WHERE ${where.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(...params) as unknown as JobRecord[];
}

export function dismissJob(db: DatabaseSync, user: UserSessionInfo, jobId: string): boolean {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as JobRecord | undefined;
  if (!row) return false;
  if (
    user.role !== 'owner' &&
    row.property_id !== null &&
    !user.allowedPropertyIds.includes(row.property_id) &&
    row.created_by !== user.email
  ) {
    return false;
  }
  db.prepare('UPDATE jobs SET dismissed_at = ? WHERE id = ?').run(new Date().toISOString(), jobId);
  emitAppEvent({ type: 'job_updated', jobId });
  return true;
}

export function dismissCompletedJobs(db: DatabaseSync, user: UserSessionInfo): number {
  const now = new Date().toISOString();
  if (user.role === 'owner') {
    const res = db
      .prepare(`UPDATE jobs SET dismissed_at = ? WHERE dismissed_at IS NULL AND status = 'completed'`)
      .run(now);
    emitAppEvent({ type: 'job_updated' });
    return Number(res.changes || 0);
  }
  if (!user.allowedPropertyIds.length) return 0;
  const placeholders = user.allowedPropertyIds.map(() => '?').join(',');
  const res = db
    .prepare(
      `UPDATE jobs
       SET dismissed_at = ?
       WHERE dismissed_at IS NULL AND status = 'completed'
         AND (property_id IN (${placeholders}) OR created_by = ?)`
    )
    .run(now, ...user.allowedPropertyIds, user.email);
  emitAppEvent({ type: 'job_updated' });
  return Number(res.changes || 0);
}

const AI_JOB_STALE_MS = 5 * 60 * 1000;
const AI_FAILED_DISPLAY_MS = 10 * 60 * 1000;

export function toAiDraftJobInfo(row: JobRecord): import('../types').AiDraftJobInfo {
  const status =
    row.status === 'queued' || row.status === 'running' || row.status === 'completed' || row.status === 'failed'
      ? row.status
      : 'failed';
  return {
    id: row.id,
    status,
    summary: row.summary ?? null,
    errorMessage: row.error_message ?? null,
    createdAt: row.created_at,
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
  };
}

export function expireStaleAiDraftJobs(db: DatabaseSync, nowMs = Date.now()): number {
  const cutoffIso = new Date(nowMs - AI_JOB_STALE_MS).toISOString();
  const nowIso = new Date(nowMs).toISOString();
  const res = db
    .prepare(
      `UPDATE jobs
       SET status = 'failed',
           finished_at = ?,
           error_message = COALESCE(error_message, 'AI draft timed out after 5 minutes. Please retry.')
       WHERE action = 'ai_draft'
         AND status IN ('queued', 'running')
         AND created_at < ?`
    )
    .run(nowIso, cutoffIso);
  return Number(res.changes || 0);
}

/**
 * Returns the active (queued/running) ai_draft job for a reservation,
 * or a recently failed job (last 10m) if no newer AI draft succeeded after it.
 */
export function getActiveAiDraftJobForReservation(
  db: DatabaseSync,
  reservationId: number,
  nowMs = Date.now()
): import('../types').AiDraftJobInfo | null {
  expireStaleAiDraftJobs(db, nowMs);

  const active = db
    .prepare(
      `SELECT * FROM jobs
       WHERE action = 'ai_draft'
         AND reservation_id = ?
         AND status IN ('queued', 'running')
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .get(reservationId) as JobRecord | undefined;

  if (active) return toAiDraftJobInfo(active);

  const failCutoffIso = new Date(nowMs - AI_FAILED_DISPLAY_MS).toISOString();
  const latest = db
    .prepare(
      `SELECT * FROM jobs
       WHERE action = 'ai_draft'
         AND reservation_id = ?
         AND created_at >= ?
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .get(reservationId, failCutoffIso) as JobRecord | undefined;

  if (!latest || latest.status !== 'failed') return null;

  const failedAt = latest.finished_at || latest.created_at;
  const newerDraft = db
    .prepare(
      `SELECT 1 FROM drafts
       WHERE reservation_id = ?
         AND template_key = 'AI_Draft'
         AND updated_at > ?
       LIMIT 1`
    )
    .get(reservationId, failedAt);
  if (newerDraft) return null;

  return toAiDraftJobInfo(latest);
}

/**
 * Lightweight single-query map of active/recently-failed ai_draft statuses for Inbox list rows.
 */
export function listActiveAiDraftStatuses(
  db: DatabaseSync,
  nowMs = Date.now()
): Map<number, 'queued' | 'running' | 'failed'> {
  expireStaleAiDraftJobs(db, nowMs);
  const map = new Map<number, 'queued' | 'running' | 'failed'>();
  const failCutoffIso = new Date(nowMs - AI_FAILED_DISPLAY_MS).toISOString();

  const rows = db
    .prepare(
      `SELECT reservation_id, status
       FROM jobs
       WHERE action = 'ai_draft'
         AND reservation_id IS NOT NULL
         AND (
           status IN ('queued', 'running')
           OR (status IN ('completed', 'failed') AND created_at >= ?)
         )
       ORDER BY created_at DESC`
    )
    .all(failCutoffIso) as Array<{ reservation_id: number; status: string }>;

  const seen = new Set<number>();
  for (const r of rows) {
    if (seen.has(r.reservation_id)) continue;
    seen.add(r.reservation_id);
    if (r.status === 'queued' || r.status === 'running' || r.status === 'failed') {
      map.set(r.reservation_id, r.status);
    }
  }
  return map;
}
