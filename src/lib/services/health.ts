import type { DatabaseSync } from 'node:sqlite';
import { maybeRunDailyIntegrityCheck } from './integrity';
import { getSystemDiskStatus } from './mirror';
import { getSchedulerStatus } from './scheduler';
import { readSettings } from './settings';

export interface PipelineIssueItem {
  unit?: string;
  ref?: string;
  date?: string;
  severity: 'error' | 'warning';
  message: string;
  actionTab?: 'messages' | 'properties' | 'pricing' | 'reports' | 'settings';
}

export interface PipelineHealthRecord {
  pipeline_key: string;
  label: string;
  status: 'healthy' | 'warning' | 'error' | 'idle';
  last_run_at: string | null;
  last_success_at: string | null;
  records_processed: number;
  error_summary: string | null;
  issues: PipelineIssueItem[];
  updated_at: string;
}

export interface SystemHealthOverview {
  overallStatus: 'healthy' | 'warning' | 'error';
  errorCount: number;
  warningCount: number;
  totalIssueCount: number;
  pipelines: PipelineHealthRecord[];
  topIssues: Array<PipelineIssueItem & { pipeline: string }>;
}

export function upsertPipelineHealth(
  db: DatabaseSync,
  input: {
    pipelineKey: string;
    label: string;
    status: 'healthy' | 'warning' | 'error' | 'idle';
    lastRunAt?: string | null;
    lastSuccessAt?: string | null;
    recordsProcessed?: number;
    errorSummary?: string | null;
    issues?: PipelineIssueItem[];
  }
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO pipeline_health (
       pipeline_key, label, status, last_run_at, last_success_at,
       records_processed, error_summary, error_details_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(pipeline_key) DO UPDATE SET
       label = excluded.label,
       status = excluded.status,
       last_run_at = COALESCE(excluded.last_run_at, pipeline_health.last_run_at),
       last_success_at = COALESCE(excluded.last_success_at, pipeline_health.last_success_at),
       records_processed = excluded.records_processed,
       error_summary = excluded.error_summary,
       error_details_json = excluded.error_details_json,
       updated_at = excluded.updated_at`
  ).run(
    input.pipelineKey,
    input.label,
    input.status,
    input.lastRunAt ?? now,
    input.lastSuccessAt ?? (input.status === 'healthy' ? now : null),
    input.recordsProcessed ?? 0,
    input.errorSummary ?? null,
    JSON.stringify(input.issues ?? []),
    now
  );
}

/**
 * Recompute all live integrity checks across the unified database so NO error is ever hidden.
 */
export function refreshAllPipelineHealth(db: DatabaseSync): SystemHealthOverview {
  const now = new Date();
  const nowIso = now.toISOString();
  const todayIso = nowIso.slice(0, 10);
  const settings = readSettings(db);
  const sched = getSchedulerStatus();

  // 1. Beds24 Bookings & Messages Sync
  const resCount = (
    db.prepare(`SELECT COUNT(*) AS c FROM reservations WHERE status IN ('confirmed','archived','enquiry')`).get() as {
      c: number;
    }
  ).c;
  const lastSyncedRow = db.prepare(`SELECT MAX(synced_at) AS ts FROM reservations`).get() as { ts: string | null };
  const b24Issues: PipelineIssueItem[] = [];
  if (sched.lastError) {
    b24Issues.push({
      severity: 'error',
      message: `Scheduler error: ${sched.lastError}`,
      actionTab: 'settings',
    });
  }
  upsertPipelineHealth(db, {
    pipelineKey: 'beds24_bookings',
    label: 'Beds24 Bookings & Messages',
    status: b24Issues.length ? 'error' : 'healthy',
    lastRunAt: sched.lastSyncAt || lastSyncedRow.ts || nowIso,
    lastSuccessAt: b24Issues.length ? null : sched.lastSyncAt || lastSyncedRow.ts || nowIso,
    recordsProcessed: resCount,
    errorSummary: b24Issues[0]?.message || null,
    issues: b24Issues,
  });

  // 2. Beds24 Daily Rates & Availability
  const rateStats = db
    .prepare(
      `SELECT COUNT(*) AS c, MAX(b24_fetched_at) AS latest, COUNT(DISTINCT property_id) AS units
       FROM daily_rates WHERE stay_date >= ?`
    )
    .get(todayIso) as { c: number; latest: string | null; units: number };
  const rateIssues: PipelineIssueItem[] = [];
  if (rateStats.units < 14) {
    rateIssues.push({
      severity: 'warning',
      message: `Only ${rateStats.units}/14 properties have future Beds24 daily rates loaded.`,
      actionTab: 'pricing',
    });
  }
  upsertPipelineHealth(db, {
    pipelineKey: 'beds24_rates',
    label: 'Beds24 Live Daily Rates',
    status: rateStats.c === 0 ? 'error' : rateIssues.length ? 'warning' : 'healthy',
    lastRunAt: rateStats.latest || nowIso,
    lastSuccessAt: rateStats.c > 0 ? rateStats.latest || nowIso : null,
    recordsProcessed: rateStats.c,
    errorSummary: rateStats.c === 0 ? 'No future daily rates imported yet.' : rateIssues[0]?.message || null,
    issues: rateStats.c === 0
      ? [{ severity: 'error', message: 'No future daily rates loaded in daily_rates.', actionTab: 'pricing' }]
      : rateIssues,
  });

  // 3. Competitor Quote Collector & Freshness
  const compRows = db
    .prepare(
      `SELECT p.name_en AS unit,
              COUNT(q.id) AS quotes,
              MAX(q.checked_at) AS latest_checked
       FROM properties p
       LEFT JOIN comp_quotes q ON q.property_id = p.id
       WHERE p.active = 1
       GROUP BY p.id
       ORDER BY p.region, p.name_en`
    )
    .all() as Array<{ unit: string; quotes: number; latest_checked: string | null }>;
  const compIssues: PipelineIssueItem[] = [];
  let totalCompQuotes = 0;
  let newestCompTs: string | null = null;
  const maxAgeHours = Math.max(24, settings.pricing_collect_hours || 24) * 3; // warn at >3x cadence
  for (const r of compRows) {
    totalCompQuotes += r.quotes;
    if (r.latest_checked && (!newestCompTs || r.latest_checked > newestCompTs)) {
      newestCompTs = r.latest_checked;
    }
    if (r.quotes === 0) {
      compIssues.push({
        unit: r.unit,
        severity: 'warning',
        message: `${r.unit}: No direct competitor quotes stored (uses shared group or Base x Index fallback).`,
        actionTab: 'pricing',
      });
    } else if (r.latest_checked) {
      const parsed = Date.parse(r.latest_checked);
      if (Number.isFinite(parsed)) {
        const ageH = Math.round((now.getTime() - parsed) / 3_600_000);
        if (ageH > maxAgeHours) {
          compIssues.push({
            unit: r.unit,
            date: r.latest_checked.slice(0, 10),
            severity: 'warning',
            message: `${r.unit}: Competitor quotes are ${Math.round(ageH / 24)}d old (last checked ${r.latest_checked.slice(0, 10)}).`,
            actionTab: 'pricing',
          });
        }
      }
    }
  }
  upsertPipelineHealth(db, {
    pipelineKey: 'comp_collector',
    label: 'Competitor Price Collector',
    status: compIssues.some((i) => i.severity === 'error')
      ? 'error'
      : compIssues.length
        ? 'warning'
        : 'healthy',
    lastRunAt: newestCompTs || nowIso,
    lastSuccessAt: totalCompQuotes > 0 ? newestCompTs || nowIso : null,
    recordsProcessed: totalCompQuotes,
    errorSummary:
      compIssues.length > 0
        ? `${compIssues.length} unit${compIssues.length === 1 ? '' : 's'} have stale or missing competitor quotes.`
        : null,
    issues: compIssues.slice(0, 20),
  });

  // 4. Financial & Reservation Data Integrity (focus on active/confirmed stays with real revenue; ignore ¥0 owner blocks)
  const badFinRows = db
    .prepare(
      `SELECT r.beds24_ref, r.reservation_no, p.name_en AS unit, r.checkin, r.checkout,
              r.subtotal, r.cleaning_fee, r.payout, r.margin, r.act_ttl
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.status = 'confirmed'
         AND (r.subtotal IS NULL OR r.payout IS NULL OR r.subtotal != 0 OR r.payout != 0)
         AND (r.subtotal IS NULL OR r.payout IS NULL OR r.margin IS NULL OR r.act_ttl IS NULL OR r.checkout <= r.checkin)
       ORDER BY r.checkin DESC
       LIMIT 30`
    )
    .all() as Array<{
    beds24_ref: string;
    reservation_no: string;
    unit: string;
    checkin: string;
    checkout: string;
    subtotal: number | null;
    cleaning_fee: number | null;
    payout: number | null;
    margin: number | null;
    act_ttl: number | null;
  }>;
  const finIssues: PipelineIssueItem[] = badFinRows.map((r) => {
    const missing: string[] = [];
    if (r.subtotal === null) missing.push('Subtotal');
    if (r.payout === null) missing.push('Payout');
    if (r.margin === null) missing.push('Margin');
    if (r.act_ttl === null) missing.push('Guests');
    if (r.checkout <= r.checkin) missing.push('Invalid Dates');
    return {
      unit: r.unit,
      ref: r.reservation_no || r.beds24_ref,
      date: r.checkin,
      severity: r.checkout <= r.checkin ? 'error' : 'warning',
      message: `${r.unit} (${r.reservation_no || r.beds24_ref}, ${r.checkin}): Missing ${missing.join(', ')} — excluded from totals, never treated as ¥0.`,
      actionTab: 'reports',
    };
  });
  upsertPipelineHealth(db, {
    pipelineKey: 'financial_integrity',
    label: 'Financial & Tax Data Integrity',
    status: finIssues.some((i) => i.severity === 'error')
      ? 'error'
      : finIssues.length
        ? 'warning'
        : 'healthy',
    lastRunAt: nowIso,
    lastSuccessAt: nowIso,
    recordsProcessed: resCount,
    errorSummary: finIssues.length
      ? `${finIssues.length} reservation${finIssues.length === 1 ? '' : 's'} have incomplete financial fields.`
      : null,
    issues: finIssues,
  });

  // 5. Pricing Guardrails (unbooked dates below 40% floor or uncertain `check` uploads)
  const floorViolations = db
    .prepare(
      `SELECT p.name_en AS unit, d.stay_date, d.b24_price, e.floor_40, d.decision_status
       FROM daily_rates d
       JOIN properties p ON p.id = d.property_id
       JOIN property_economics e ON e.property_id = d.property_id
       WHERE d.stay_date >= ? AND d.stay_date <= date(?, '+90 days')
         AND (
           d.decision_status IN ('check', 'failed')
           OR (COALESCE(d.rooms_avail, 1) > 0 AND d.b24_price IS NOT NULL AND d.b24_price < e.floor_40)
         )
       ORDER BY CASE WHEN d.decision_status IN ('check','failed') THEN 0 ELSE 1 END, d.stay_date ASC
       LIMIT 25`
    )
    .all(todayIso, todayIso) as Array<{
    unit: string;
    stay_date: string;
    b24_price: number | null;
    floor_40: number;
    decision_status: string;
  }>;
  const pricingIssues: PipelineIssueItem[] = floorViolations.map((v) => ({
    unit: v.unit,
    date: v.stay_date,
    severity: v.decision_status === 'check' || v.decision_status === 'failed' ? 'error' : 'warning',
    message:
      v.decision_status === 'check' || v.decision_status === 'failed'
        ? `${v.unit} (${v.stay_date}): Price upload outcome uncertain (${v.decision_status}) — verify before retrying.`
        : `${v.unit} (${v.stay_date}): Live Beds24 ¥${(v.b24_price || 0).toLocaleString()} is below 40% floor ¥${v.floor_40.toLocaleString()}.`,
    actionTab: 'pricing',
  }));
  upsertPipelineHealth(db, {
    pipelineKey: 'pricing_guardrails',
    label: 'Pricing Floor & Upload Guardrails',
    status: pricingIssues.some((i) => i.severity === 'error')
      ? 'error'
      : pricingIssues.length
        ? 'warning'
        : 'healthy',
    lastRunAt: nowIso,
    lastSuccessAt: nowIso,
    recordsProcessed: rateStats.c,
    errorSummary: pricingIssues.length
      ? `${pricingIssues.length} pricing alert${pricingIssues.length === 1 ? '' : 's'} in the next 90 days.`
      : null,
    issues: pricingIssues,
  });

  // 6. Reviews & Reputation Monitor (actionable = last 30 days only; older reviews sit quietly in Archive)
  const revStats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN reply_status != 'replied' AND review_date >= date('now', '-30 days') THEN 1 ELSE 0 END) AS unreplied_recent,
              MAX(review_date) AS latest
       FROM reviews`
    )
    .get() as { total: number; unreplied_recent: number | null; latest: string | null };
  const unreplied = revStats.unreplied_recent || 0;
  const lowScoreUnits = db
    .prepare(
      `SELECT p.name_en AS unit, r.ota, ROUND(AVG(r.overall_score), 2) AS avg_score, COUNT(*) AS cnt
       FROM reviews r JOIN properties p ON p.id = r.property_id
       WHERE r.overall_score IS NOT NULL
       GROUP BY r.property_id, r.ota
       HAVING (r.ota = 'ABB' AND AVG(r.overall_score) < 4.7) OR (r.ota = 'BKG' AND AVG(r.overall_score) < 8.5)`
    )
    .all() as Array<{ unit: string; ota: string; avg_score: number; cnt: number }>;
  const revIssues: PipelineIssueItem[] = [];
  const readSyncSetting = (key: string): string | null => {
    try {
      const row = db.prepare(`SELECT value_json FROM settings WHERE key = ?`).get(key) as
        | { value_json: string }
        | undefined;
      if (!row?.value_json) return null;
      const parsed = JSON.parse(row.value_json);
      return typeof parsed === 'string' && parsed ? parsed : null;
    } catch {
      return null;
    }
  };
  const lastRevSyncAt = readSyncSetting('last_reviews_sync_at');
  const lastRevSyncErr = readSyncSetting('last_reviews_sync_error');
  const revTokenConfigured = Boolean(
    process.env.BEDS24_CHANNELS_REFRESH_TOKEN && process.env.BEDS24_CHANNELS_REFRESH_TOKEN.trim().length > 10
  );
  if (lastRevSyncErr) {
    revIssues.push({
      severity: 'error',
      message: `Reviews sync error: ${lastRevSyncErr.slice(0, 140)}`,
      actionTab: 'reports',
    });
  } else if (revTokenConfigured) {
    const syncAgeHours = lastRevSyncAt ? (Date.now() - Date.parse(lastRevSyncAt)) / 3_600_000 : Infinity;
    if (!lastRevSyncAt || !Number.isFinite(syncAgeHours) || syncAgeHours > 24) {
      revIssues.push({
        severity: 'warning',
        message: lastRevSyncAt
          ? `Reviews last synced ${Math.round(syncAgeHours)}h ago (expected every 6h).`
          : 'Reviews sync has not run yet since Channels token was added.',
        actionTab: 'reports',
      });
    }
  }
  if (unreplied > 0) {
    revIssues.push({
      severity: 'warning',
      message: `${unreplied} guest review${unreplied === 1 ? '' : 's'} awaiting host reply.`,
      actionTab: 'reports',
    });
  }
  for (const l of lowScoreUnits) {
    revIssues.push({
      unit: l.unit,
      severity: 'warning',
      message: `${l.unit} (${l.ota}): Average rating ${l.avg_score} is below target threshold (${l.cnt} reviews).`,
      actionTab: 'reports',
    });
  }
  const hasRevError = revIssues.some((i) => i.severity === 'error');
  upsertPipelineHealth(db, {
    pipelineKey: 'reviews_sync',
    label: 'Reviews & Reputation Monitor',
    status: hasRevError ? 'error' : revIssues.length ? 'warning' : 'healthy',
    lastRunAt: lastRevSyncAt || revStats.latest || nowIso,
    lastSuccessAt: lastRevSyncAt || (revStats.total > 0 ? revStats.latest || nowIso : null),
    recordsProcessed: revStats.total,
    errorSummary: revIssues[0]?.message || null,
    issues: revIssues,
  });

  // 7. Mirror Sheet, DB Integrity & SSD Storage Budget
  const disk = getSystemDiskStatus(db, settings.disk_alert_gb);
  const integrity = maybeRunDailyIntegrityCheck(db);
  const storageIssues: PipelineIssueItem[] = [];
  if (!integrity.ok) {
    storageIssues.push({
      severity: 'error',
      message: `Database integrity check failed: ${integrity.detail}`,
      actionTab: 'settings',
    });
  }
  if (disk.overLimit) {
    storageIssues.push({
      severity: 'error',
      message: `Local SSD data folder (${disk.totalAppMb} MB) exceeds configured budget (${disk.ssdLimitMb} MB).`,
      actionTab: 'settings',
    });
  }
  if (disk.lowDiskWarning) {
    storageIssues.push({
      severity: 'warning',
      message: `Mac SSD free space (${disk.freeGb} GB) is below threshold (${settings.disk_alert_gb} GB).`,
      actionTab: 'settings',
    });
  }
  upsertPipelineHealth(db, {
    pipelineKey: 'mirror_backup',
    label: 'Mirror Sheet & Local SSD',
    status: storageIssues.some((i) => i.severity === 'error')
      ? 'error'
      : storageIssues.length
        ? 'warning'
        : 'healthy',
    lastRunAt: disk.lastMirrorAt || nowIso,
    lastSuccessAt: disk.lastMirrorAt || nowIso,
    recordsProcessed: Math.round(disk.totalAppMb || 0),
    errorSummary: storageIssues[0]?.message || null,
    issues: storageIssues,
  });

  return getSystemHealthOverview(db);
}

export function getSystemHealthOverview(db: DatabaseSync): SystemHealthOverview {
  const rows = db
    .prepare(
      `SELECT pipeline_key, label, status, last_run_at, last_success_at,
              records_processed, error_summary, error_details_json, updated_at
       FROM pipeline_health
       ORDER BY CASE status WHEN 'error' THEN 0 WHEN 'warning' THEN 1 WHEN 'healthy' THEN 2 ELSE 3 END, pipeline_key`
    )
    .all() as Array<{
    pipeline_key: string;
    label: string;
    status: 'healthy' | 'warning' | 'error' | 'idle';
    last_run_at: string | null;
    last_success_at: string | null;
    records_processed: number;
    error_summary: string | null;
    error_details_json: string;
    updated_at: string;
  }>;

  const pipelines: PipelineHealthRecord[] = rows.map((r) => {
    let issues: PipelineIssueItem[] = [];
    try {
      issues = JSON.parse(r.error_details_json || '[]');
    } catch {
      issues = [];
    }
    return {
      pipeline_key: r.pipeline_key,
      label: r.label,
      status: r.status,
      last_run_at: r.last_run_at,
      last_success_at: r.last_success_at,
      records_processed: r.records_processed,
      error_summary: r.error_summary,
      issues,
      updated_at: r.updated_at,
    };
  });

  const topIssues: Array<PipelineIssueItem & { pipeline: string }> = [];
  let errorCount = 0;
  let warningCount = 0;

  for (const p of pipelines) {
    for (const iss of p.issues) {
      if (iss.severity === 'error') errorCount++;
      else warningCount++;
      topIssues.push({ ...iss, pipeline: p.label });
    }
  }

  topIssues.sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1));

  return {
    overallStatus: errorCount > 0 ? 'error' : warningCount > 0 ? 'warning' : 'healthy',
    errorCount,
    warningCount,
    totalIssueCount: errorCount + warningCount,
    pipelines,
    topIssues: topIssues.slice(0, 40),
  };
}
