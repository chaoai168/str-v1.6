import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { DatabaseSync } from 'node:sqlite';
import { resolveDbPath } from '../db';
import { runDatabaseIntegrityCheck } from './integrity';
import { maybeAutoUploadFirstOfMonthTax } from './reports';
import { readSettings } from './settings';
import { buildMirrorTabPayloads, DEFAULT_MIRROR_SHEET_ID, uploadSheetsTabs } from './sheets-client';

export interface DiskStatus {
  freeGb: number;
  totalGb: number;
  dbSizeMb: number;
  backupsMb: number;
  exportsMb: number;
  totalAppMb: number;
  ssdLimitMb: number;
  overLimit: boolean;
  backupCount: number;
  lowDiskWarning: boolean;
  lastMirrorAt: string | null;
}

const SHEET_MIRROR_MIN_INTERVAL_MS = 5 * 60_000;
const SHEET_MIRROR_DEBOUNCE_MS = 10_000;
const SHEET_MIRROR_STALE_LOCK_MS = 3 * 60_000;
const SCHEDULED_BACKUP_INTERVAL_MS = 60 * 60_000;

const globalForMirror = globalThis as unknown as {
  __strMirrorTimer?: ReturnType<typeof setTimeout> | null;
  __strMirrorRunning?: boolean;
  __strSheetMirrorInFlight?: boolean;
  __strSheetMirrorStartedAtMs?: number;
  __strSheetMirrorPending?: boolean;
  __strLastSheetMirrorAtMs?: number;
  __strLastBackupAtMs?: number;
  __strLastMirrorAt?: string | null;
};

function dirSizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

export function getSystemDiskStatus(db: DatabaseSync, alertThresholdGb = 5): DiskStatus {
  const settings = readSettings(db);
  const dbPath = resolveDbPath();
  let dbBytes = 0;
  if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
    dbBytes = fs.statSync(dbPath).size;
    if (fs.existsSync(`${dbPath}-wal`)) dbBytes += fs.statSync(`${dbPath}-wal`).size;
  }

  const backupDir = path.join(process.cwd(), 'data', 'backups');
  const exportDir = path.join(process.cwd(), 'data', 'exports');
  const backupsBytes = dirSizeBytes(backupDir);
  const exportsBytes = dirSizeBytes(exportDir);
  const totalAppMb = Number(((dbBytes + backupsBytes + exportsBytes) / (1024 * 1024)).toFixed(2));

  let freeGb = 0;
  let totalGb = 0;
  try {
    const stat = fs.statfsSync(process.cwd());
    freeGb = Number(((stat.bavail * stat.bsize) / 1024 ** 3).toFixed(2));
    totalGb = Number(((stat.blocks * stat.bsize) / 1024 ** 3).toFixed(2));
  } catch {
    // ignore
  }

  const backupCount = fs.existsSync(backupDir)
    ? fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite.gz')).length
    : 0;

  db.prepare('SELECT 1').get();

  return {
    freeGb,
    totalGb,
    dbSizeMb: Number((dbBytes / (1024 * 1024)).toFixed(2)),
    backupsMb: Number((backupsBytes / (1024 * 1024)).toFixed(2)),
    exportsMb: Number((exportsBytes / (1024 * 1024)).toFixed(2)),
    totalAppMb,
    ssdLimitMb: settings.ssd_limit_mb,
    overLimit: totalAppMb > settings.ssd_limit_mb,
    backupCount,
    lowDiskWarning: freeGb > 0 && freeGb < alertThresholdGb,
    lastMirrorAt: globalForMirror.__strLastMirrorAt ?? null,
  };
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const escape = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => escape(r[h])).join(','))].join('\n');
}

export function runReadOnlyMirrorAndBackup(
  db: DatabaseSync,
  options?: { skipIntegrityCheck?: boolean }
): {
  exportDir: string;
  tabsExported: Record<string, number>;
  backupFile: string | null;
  prunedBackups: number;
} {
  const settings = readSettings(db);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const exportDir = path.join(process.cwd(), 'data', 'exports', 'latest-sheet-mirror');
  fs.mkdirSync(exportDir, { recursive: true, mode: 0o700 });

  const tables: Record<string, Array<Record<string, unknown>>> = {
    Properties: db
      .prepare(
        `SELECT code, name_en, name_ja, region, beds24_property_id, beds24_room_id, checkin_time, checkout_time, active
         FROM properties ORDER BY region, code`
      )
      .all() as Array<Record<string, unknown>>,
    Reservations_Active: db
      .prepare(
        `SELECT r.beds24_ref, r.reservation_no, p.name_en AS property, r.status, r.ota, r.checkin, r.checkout, r.nights,
                r.guest_first, r.guest_last, r.guest_lang, r.adults, r.children, r.act_ttl, r.clean_status,
                r.subtotal, r.cleaning_fee, r.commission, r.payout, r.act_clean, r.mgmt_fee, r.margin
         FROM reservations r JOIN properties p ON p.id = r.property_id
         WHERE r.status = 'confirmed'
         ORDER BY r.checkin ASC`
      )
      .all() as Array<Record<string, unknown>>,
    Enquiries: db
      .prepare(
        `SELECT r.beds24_ref, r.reservation_no, p.name_en AS property,
                CASE WHEN r.retired_at IS NOT NULL THEN 'Retired' ELSE 'Active' END AS enquiry_status,
                r.ota, r.checkin, r.checkout, r.nights, r.guest_first, r.guest_last, r.guest_lang,
                r.adults, r.children, r.needs_reply, r.reply_not_required, r.received_at,
                (SELECT MAX(sent_at) FROM messages m WHERE m.reservation_id = r.id) AS last_message_at,
                r.retired_at
         FROM reservations r JOIN properties p ON p.id = r.property_id
         WHERE r.status = 'enquiry'
         ORDER BY CASE WHEN r.retired_at IS NULL THEN 0 ELSE 1 END, r.received_at DESC`
      )
      .all() as Array<Record<string, unknown>>,
    Reservations_Archive: db
      .prepare(
        `SELECT r.beds24_ref, r.reservation_no, p.name_en AS property, r.status, r.ota, r.checkin, r.checkout, r.nights, r.payout
         FROM reservations r JOIN properties p ON p.id = r.property_id
         WHERE r.status = 'archived'
         ORDER BY r.checkout DESC LIMIT 1000`
      )
      .all() as Array<Record<string, unknown>>,
    Res_Xxl: db
      .prepare(
        `SELECT r.beds24_ref, r.reservation_no, p.name_en AS property, r.ota, r.checkin, r.checkout, r.nights, r.payout
         FROM reservations r JOIN properties p ON p.id = r.property_id
         WHERE r.status = 'cancelled'
         ORDER BY r.checkin DESC LIMIT 500`
      )
      .all() as Array<Record<string, unknown>>,
    Templates: db
      .prepare(
        `SELECT t.scope, COALESCE(p.name_en, 'GLOBAL') AS property, t.template_key, t.language, t.timing_rule, t.version, t.updated_at, t.body
         FROM templates t LEFT JOIN properties p ON p.id = t.property_id
         ORDER BY t.scope, property, t.template_key, t.language`
      )
      .all() as Array<Record<string, unknown>>,
    Knowledge_Base: db
      .prepare(
        `SELECT k.scope, COALESCE(p.name_en, k.region, 'GLOBAL') AS target, k.category, k.question, k.answer_en, k.answer_ja, k.source_type, k.updated_at
         FROM kb_entries k LEFT JOIN properties p ON p.id = k.property_id
         WHERE k.status = 'active'`
      )
      .all() as Array<Record<string, unknown>>,
    Audit_Log: db
      .prepare(`SELECT id, created_at, actor_email, action, entity_type, entity_id FROM audit_log ORDER BY id DESC LIMIT 500`)
      .all() as Array<Record<string, unknown>>,
  };

  const tabsExported: Record<string, number> = {};
  for (const [tabName, rows] of Object.entries(tables)) {
    tabsExported[tabName] = rows.length;
    fs.writeFileSync(path.join(exportDir, `${tabName}.csv`), toCsv(rows), 'utf8');
  }
  fs.writeFileSync(
    path.join(exportDir, 'manifest.json'),
    JSON.stringify({ exportedAt: new Date().toISOString(), tabs: tabsExported }, null, 2),
    'utf8'
  );

  // Compressed SQLite backup with BOTH 30-file cap AND ssd_limit_mb enforcement
  const dbPath = resolveDbPath();
  let backupFile: string | null = null;
  let prunedBackups = 0;

  if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
    if (!options?.skipIntegrityCheck) {
      runDatabaseIntegrityCheck(db);
    }
    const backupDir = path.join(process.cwd(), 'data', 'backups');
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const tmpSnap = path.join(backupDir, `.snap-${stamp}-${process.pid}.sqlite`);
    try {
      // Atomic, crash-safe standalone snapshot (never copies truncated uncheckpointed WAL pages)
      db.exec(`VACUUM INTO '${tmpSnap.replace(/'/g, "''")}';`);
      const raw = fs.readFileSync(tmpSnap);
      const gz = zlib.gzipSync(raw, { level: 6 });
      backupFile = path.join(backupDir, `str-unified-${stamp}.sqlite.gz`);
      fs.writeFileSync(backupFile, gz, { mode: 0o600 });
    } finally {
      if (fs.existsSync(tmpSnap)) {
        try {
          fs.unlinkSync(tmpSnap);
        } catch {
          // ignore cleanup failure
        }
      }
    }

    const files = fs
      .readdirSync(backupDir)
      .filter((f) => f.endsWith('.sqlite.gz'))
      .sort()
      .reverse();

    // 1. Prune beyond 30 backups
    for (const stale of files.slice(30)) {
      fs.unlinkSync(path.join(backupDir, stale));
      prunedBackups++;
    }

    // 2. Enforce ssd_limit_mb by pruning oldest backups (always keeping newest 3)
    const remaining = fs
      .readdirSync(backupDir)
      .filter((f) => f.endsWith('.sqlite.gz'))
      .sort()
      .reverse();
    if (remaining.length > 3) {
      let totalAppMb = getSystemDiskStatus(db, settings.disk_alert_gb).totalAppMb;
      while (remaining.length > 3 && totalAppMb > settings.ssd_limit_mb) {
        const oldest = remaining.pop();
        if (!oldest) break;
        const fullPath = path.join(backupDir, oldest);
        let sizeMb = 0;
        try {
          sizeMb = fs.statSync(fullPath).size / (1024 * 1024);
        } catch {
          // ignore
        }
        fs.unlinkSync(fullPath);
        totalAppMb = Math.max(0, totalAppMb - sizeMb);
        prunedBackups++;
      }
    }
    globalForMirror.__strLastBackupAtMs = Date.now();
  }

  globalForMirror.__strLastMirrorAt = new Date().toISOString();
  return { exportDir, tabsExported, backupFile, prunedBackups };
}

function getLatestBackupMtimeMs(): number {
  const backupDir = path.join(process.cwd(), 'data', 'backups');
  if (!fs.existsSync(backupDir)) return 0;
  let latest = 0;
  for (const name of fs.readdirSync(backupDir)) {
    if (!name.endsWith('.sqlite.gz')) continue;
    try {
      const mtime = fs.statSync(path.join(backupDir, name)).mtimeMs;
      if (mtime > latest) latest = mtime;
    } catch {
      // ignore
    }
  }
  return latest;
}

/**
 * Calm scheduled local backup (at most once per hour by default).
 * Replaces the old per-click VACUUM INTO + gzipSync storm so normal edits never
 * freeze the server or burn through the 30-backup history ring.
 */
export function maybeRunScheduledLocalBackup(
  db: DatabaseSync,
  minIntervalMs = SCHEDULED_BACKUP_INTERVAL_MS,
  nowMs = Date.now()
): { ran: boolean; backupFile: string | null } {
  if (globalForMirror.__strMirrorRunning) return { ran: false, backupFile: null };
  const lastMs = Math.max(globalForMirror.__strLastBackupAtMs ?? 0, getLatestBackupMtimeMs());
  if (lastMs > 0 && nowMs - lastMs < minIntervalMs) {
    globalForMirror.__strLastBackupAtMs = lastMs;
    return { ran: false, backupFile: null };
  }
  globalForMirror.__strMirrorRunning = true;
  try {
    const out = runReadOnlyMirrorAndBackup(db, { skipIntegrityCheck: true });
    globalForMirror.__strLastBackupAtMs = nowMs;
    return { ran: true, backupFile: out.backupFile };
  } catch {
    return { ran: false, backupFile: null };
  } finally {
    globalForMirror.__strMirrorRunning = false;
  }
}

export interface SheetMirrorScheduleOptions {
  allowInTest?: boolean;
  minIntervalMs?: number;
  debounceMs?: number;
  uploader?: (sheetId: string, tabs: ReturnType<typeof buildMirrorTabPayloads>) => Promise<unknown>;
  onAfterUpload?: () => Promise<unknown>;
}

/**
 * Throttled, non-overlapping background Google Sheet mirror push.
 * - Never runs VACUUM INTO, PRAGMA integrity_check, gzipSync, or local CSV dumps on user edits.
 * - Coalesces rapid edits (10s debounce) and enforces at most 1 Sheet push per 5 minutes.
 * - Guarantees at most 1 upload in flight at any time; if edits arrive mid-upload, queues 1 follow-up.
 */
export function scheduleInstantMirrorUpdate(db: DatabaseSync, options?: SheetMirrorScheduleOptions): void {
  if (
    !options?.allowInTest &&
    (process.env.NODE_ENV === 'test' || process.env.STR_DB_PATH?.includes('str-unified-test-'))
  ) {
    return;
  }
  const settings = readSettings(db);
  if (!settings.sheet_mirror_enabled || !settings.sheet_mirror_instant) return;

  const allowPush =
    Boolean(options?.uploader) || process.platform === 'linux' || process.env.STR_ALLOW_LOCAL_MIRROR === '1';
  if (!allowPush) return;

  const isStaleLock =
    Boolean(globalForMirror.__strSheetMirrorInFlight) &&
    Boolean(globalForMirror.__strSheetMirrorStartedAtMs) &&
    Date.now() - (globalForMirror.__strSheetMirrorStartedAtMs || 0) >= SHEET_MIRROR_STALE_LOCK_MS;
  if (isStaleLock) {
    globalForMirror.__strSheetMirrorInFlight = false;
    globalForMirror.__strSheetMirrorStartedAtMs = 0;
  }

  if (globalForMirror.__strSheetMirrorInFlight) {
    globalForMirror.__strSheetMirrorPending = true;
    return;
  }

  // Already scheduled — let the existing throttled timer coalesce all edits in this window
  if (globalForMirror.__strMirrorTimer) return;

  const minIntervalMs = options?.minIntervalMs ?? SHEET_MIRROR_MIN_INTERVAL_MS;
  const debounceMs = options?.debounceMs ?? SHEET_MIRROR_DEBOUNCE_MS;
  const lastMs = globalForMirror.__strLastSheetMirrorAtMs ?? 0;
  const remainingThrottleMs = lastMs > 0 ? Math.max(0, lastMs + minIntervalMs - Date.now()) : 0;
  const delayMs = Math.max(debounceMs, remainingThrottleMs);

  globalForMirror.__strMirrorTimer = setTimeout(() => {
    globalForMirror.__strMirrorTimer = null;
    if (
      globalForMirror.__strSheetMirrorInFlight &&
      globalForMirror.__strSheetMirrorStartedAtMs &&
      Date.now() - globalForMirror.__strSheetMirrorStartedAtMs < SHEET_MIRROR_STALE_LOCK_MS
    ) {
      globalForMirror.__strSheetMirrorPending = true;
      return;
    }
    const runStartedAt = Date.now();
    globalForMirror.__strSheetMirrorInFlight = true;
    globalForMirror.__strSheetMirrorStartedAtMs = runStartedAt;
    globalForMirror.__strSheetMirrorPending = false;

    void (async () => {
      try {
        const latestSettings = readSettings(db);
        if (!latestSettings.sheet_mirror_enabled || !latestSettings.sheet_mirror_instant) return;
        const sheetId = latestSettings.sheet_mirror_spreadsheet_id || DEFAULT_MIRROR_SHEET_ID;
        const tabs = buildMirrorTabPayloads(db);
        const uploadFn = options?.uploader ?? uploadSheetsTabs;
        await uploadFn(sheetId, tabs);
        if (options?.onAfterUpload) {
          await options.onAfterUpload();
        } else {
          await maybeAutoUploadFirstOfMonthTax(db);
        }
        globalForMirror.__strLastSheetMirrorAtMs = Date.now();
        globalForMirror.__strLastMirrorAt = new Date().toISOString();
      } catch {
        // mirror failure must never interrupt operator work
      } finally {
        if (globalForMirror.__strSheetMirrorStartedAtMs === runStartedAt) {
          globalForMirror.__strSheetMirrorInFlight = false;
          globalForMirror.__strSheetMirrorStartedAtMs = 0;
        }
        if (globalForMirror.__strSheetMirrorPending) {
          globalForMirror.__strSheetMirrorPending = false;
          scheduleInstantMirrorUpdate(db, options);
        }
      }
    })();
  }, delayMs);
  if (typeof globalForMirror.__strMirrorTimer.unref === 'function') {
    globalForMirror.__strMirrorTimer.unref();
  }
}

export function resetMirrorStateForTest(): void {
  if (globalForMirror.__strMirrorTimer) {
    clearTimeout(globalForMirror.__strMirrorTimer);
    globalForMirror.__strMirrorTimer = null;
  }
  globalForMirror.__strMirrorRunning = false;
  globalForMirror.__strSheetMirrorInFlight = false;
  globalForMirror.__strSheetMirrorStartedAtMs = 0;
  globalForMirror.__strSheetMirrorPending = false;
  globalForMirror.__strLastSheetMirrorAtMs = 0;
  globalForMirror.__strLastBackupAtMs = 0;
  globalForMirror.__strLastMirrorAt = null;
}
