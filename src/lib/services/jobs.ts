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
  emitAppEvent({ type: 'job_updated', jobId });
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
