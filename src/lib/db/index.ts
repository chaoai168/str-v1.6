import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from './migrations';

const globalForDb = globalThis as unknown as {
  __strUnifiedDb?: DatabaseSync;
  __strUnifiedDbPath?: string;
};

export function resolveDbPath(): string {
  return (
    process.env.STR_DB_PATH ||
    path.join(process.cwd(), 'data', 'str-unified.sqlite')
  );
}

export function getDb(): DatabaseSync {
  const targetPath = resolveDbPath();
  if (globalForDb.__strUnifiedDb && globalForDb.__strUnifiedDbPath === targetPath) {
    return globalForDb.__strUnifiedDb;
  }

  if (globalForDb.__strUnifiedDb) {
    try {
      globalForDb.__strUnifiedDb.close();
    } catch {
      // ignore close errors during test path switches
    }
  }

  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 15000;');

  runMigrations(db);
  recoverInterruptedOperations(db);

  globalForDb.__strUnifiedDb = db;
  globalForDb.__strUnifiedDbPath = targetPath;

  return db;
}

/**
 * Safety invariant: if the process crashed/restarted mid-send or mid-upload,
 * NEVER auto-replay ambiguous external writes. Transition them to 'check'
 * so the operator can verify on Beds24 first.
 */
export function recoverInterruptedOperations(db: DatabaseSync): {
  recoveredDrafts: number;
  recoveredJobs: number;
} {
  const now = new Date().toISOString();

  const draftRes = db
    .prepare(
      `UPDATE drafts
       SET state = 'check',
           error_detail = COALESCE(error_detail, 'Server restarted while delivery was in progress. Verify on Beds24 before retrying.'),
           updated_at = ?
       WHERE state = 'sending'`
    )
    .run(now);

  const jobRes = db
    .prepare(
      `UPDATE jobs
       SET status = CASE
             WHEN action IN ('send_message', 'upload_prices') THEN 'check'
             ELSE 'failed'
           END,
           finished_at = ?,
           error_message = COALESCE(error_message, 'Interrupted by server restart; check outcome before retrying.')
       WHERE status IN ('queued', 'running')`
    )
    .run(now);

  return {
    recoveredDrafts: Number(draftRes.changes || 0),
    recoveredJobs: Number(jobRes.changes || 0),
  };
}

export function closeDbForTests(): void {
  if (globalForDb.__strUnifiedDb) {
    try {
      globalForDb.__strUnifiedDb.close();
    } catch {
      // ignore
    }
    globalForDb.__strUnifiedDb = undefined;
    globalForDb.__strUnifiedDbPath = undefined;
  }
}

export function recordAudit(
  db: DatabaseSync,
  actorEmail: string,
  action: string,
  entityType: string,
  entityId: string | number,
  before: unknown,
  after: unknown
): void {
  db.prepare(
    `INSERT INTO audit_log (actor_email, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    actorEmail,
    action,
    entityType,
    String(entityId),
    before === undefined ? null : JSON.stringify(before),
    after === undefined ? null : JSON.stringify(after),
    new Date().toISOString()
  );
}
