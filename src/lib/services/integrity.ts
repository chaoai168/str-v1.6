import type { DatabaseSync } from 'node:sqlite';
import { recordHomeFeedEvent } from './ops';

export interface DbIntegrityStatus {
  ok: boolean;
  detail: string;
  checkedAt: string;
}

const INTEGRITY_SETTING_KEY = 'db_integrity_last';
const DAILY_MS = 24 * 3_600_000;

export function readLastIntegrityCheck(db: DatabaseSync): DbIntegrityStatus | null {
  try {
    const row = db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(INTEGRITY_SETTING_KEY) as { value_json: string } | undefined;
    if (!row?.value_json) return null;
    const parsed = JSON.parse(row.value_json) as Partial<DbIntegrityStatus>;
    if (typeof parsed.ok !== 'boolean' || typeof parsed.checkedAt !== 'string') return null;
    return {
      ok: parsed.ok,
      detail: typeof parsed.detail === 'string' ? parsed.detail : parsed.ok ? 'ok' : 'unknown error',
      checkedAt: parsed.checkedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Runs single-process `PRAGMA integrity_check(1)`, persists the latest result in `settings`,
 * and raises a deduplicated daily `db_integrity_alert` on the Home tab if any anomaly is found.
 */
export function runDatabaseIntegrityCheck(db: DatabaseSync): DbIntegrityStatus {
  const checkedAt = new Date().toISOString();
  let ok = false;
  let detail = 'unknown error';

  try {
    const rows = db.prepare('PRAGMA integrity_check(1)').all() as Array<Record<string, unknown>>;
    const firstVal = rows[0] ? String(Object.values(rows[0])[0] ?? '') : '';
    ok = firstVal.trim().toLowerCase() === 'ok';
    detail = ok ? 'ok' : firstVal || 'integrity_check returned empty result';
  } catch (err) {
    ok = false;
    detail = err instanceof Error ? err.message : String(err);
  }

  const status: DbIntegrityStatus = { ok, detail, checkedAt };

  try {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(INTEGRITY_SETTING_KEY, JSON.stringify(status), checkedAt);
  } catch {
    // Do not mask integrity result if settings write fails on a damaged DB
  }

  if (!ok) {
    try {
      const jstDay = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
      recordHomeFeedEvent(db, {
        eventType: 'db_integrity_alert',
        dedupKey: `db_integrity:${jstDay}`,
        propertyId: null,
        payload: {
          integritySummary: `Database integrity check failed (${detail.slice(0, 160)})`,
        },
        eventAt: checkedAt,
      });
    } catch {
      // Best-effort Home alert
    }
  }

  return status;
}

export function maybeRunDailyIntegrityCheck(db: DatabaseSync, nowMs = Date.now()): DbIntegrityStatus {
  const last = readLastIntegrityCheck(db);
  if (last) {
    const ageMs = nowMs - Date.parse(last.checkedAt);
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < DAILY_MS) {
      return last;
    }
  }
  return runDatabaseIntegrityCheck(db);
}
