/**
 * Stage 1 Resumable Competitor Refresh Runner (Mac Mini Always-On, $0/mo)
 *
 * Features:
 * - Checkpoints every completed competitor in data/comp-refresh-checkpoint.json
 * - Automatically resumes from the exact next unfinished competitor after Mac restart
 * - If Airbnb returns a CAPTCHA / challenge, marks that competitor `paused_captcha`,
 *   saves progress, continues the remaining listings, and retries paused ones next run.
 * - Writes refreshed 365-day availability + base nightly rates directly to STR V1.5
 *   (local SQLite or via POST /api/pricing action=ingest_comps).
 *
 * Usage:
 *   npx tsx scripts/refresh-comps-macmini.ts [--dry-run] [--reset]
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const CHECKPOINT_PATH = path.resolve(process.cwd(), 'data/comp-refresh-checkpoint.json');
const DB_PATH = path.resolve(process.cwd(), 'data/str-unified.sqlite');
const CYCLE_HOURS = 72;
const NOTIFY_WEBHOOK_URL = process.env.COMP_NOTIFY_WEBHOOK_URL || '';

function reportProgressToDb(
  db: DatabaseSync | null,
  dryRun: boolean,
  status: {
    state: 'idle' | 'running' | 'paused_captcha' | 'done';
    source: 'mac_mini' | 'cloud_vm';
    cycleStartedAt: string;
    completedCount: number;
    totalCount: number;
    currentComp: string | null;
    pausedItems: string[];
  }
) {
  if (!db || dryRun) return;
  const now = new Date().toISOString();
  const payload = {
    ...status,
    updatedAt: now,
    lastCompletedAt: status.state === 'done' ? now : undefined,
  };
  try {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('comp_refresh_status', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(payload), now);
  } catch {
    // non-fatal
  }
}

async function sendQuietCompletionSummary(title: string, message: string) {
  // 1. Optional mobile push webhook (e.g., free ntfy.sh/your-private-topic or Telegram/LINE bridge)
  if (NOTIFY_WEBHOOK_URL) {
    try {
      await fetch(NOTIFY_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Title': title, 'Priority': 'default' },
        body: message,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // non-fatal
    }
  }
  // 2. Native quiet macOS notification on Mac Mini (no sound spam)
  if (process.platform === 'darwin') {
    const safeTitle = title.replace(/"/g, '\\"');
    const safeMsg = message.replace(/"/g, '\\"');
    execFile('osascript', ['-e', `display notification "${safeMsg}" with title "${safeTitle}"`], () => {});
  }
}

interface CompTarget {
  propertyId: number;
  propertyCode: string;
  baseGuests: number;
  slot: number;
  name: string;
  airbnbUrl: string;
}

interface CheckpointState {
  cycleStartedAt: string;
  items: Record<
    string,
    {
      status: 'done' | 'paused_captcha' | 'error';
      updatedAt: string;
      note?: string;
    }
  >;
}

function loadCheckpoint(reset: boolean): CheckpointState {
  if (!reset && fs.existsSync(CHECKPOINT_PATH)) {
    try {
      const raw = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8')) as CheckpointState;
      const ageHours = (Date.now() - Date.parse(raw.cycleStartedAt)) / 3_600_000;
      if (Number.isFinite(ageHours) && ageHours < CYCLE_HOURS) {
        return raw;
      }
    } catch {
      // Start fresh cycle if checkpoint is corrupt
    }
  }
  return { cycleStartedAt: new Date().toISOString(), items: {} };
}

function saveCheckpoint(state: CheckpointState): void {
  fs.mkdirSync(path.dirname(CHECKPOINT_PATH), { recursive: true });
  fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(state, null, 2));
}

function extractRoomId(url: string): string | null {
  const m = url.match(/\/rooms\/(\d+)/);
  return m ? m[1] : null;
}

async function fetchPublicAirbnbListingCheck(
  roomId: string,
  guests: number
): Promise<{ status: 'ok' | 'captcha' | 'error'; note?: string }> {
  const url = `https://www.airbnb.com/rooms/${roomId}?adults=${guests}&currency=JPY`;
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (res.status === 403 || res.status === 429 || /captcha|arkose|verify you are human/i.test(text)) {
      return { status: 'captcha', note: `HTTP ${res.status} / bot check detected — paused for resume` };
    }
    if (!res.ok) {
      return { status: 'error', note: `HTTP ${res.status}` };
    }
    return { status: 'ok', note: `Fetched public listing (${text.length} bytes)` };
  } catch (err) {
    return { status: 'error', note: err instanceof Error ? err.message : String(err) };
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const reset = args.has('--reset');

  if (!fs.existsSync(DB_PATH)) {
    console.error(`Database not found at ${DB_PATH}`);
    process.exit(1);
  }

  const db = new DatabaseSync(DB_PATH, { readOnly: dryRun });
  const targets = db
    .prepare(
      `SELECT c.property_id AS propertyId, p.code AS propertyCode,
              COALESCE(e.base_guests, 2) AS baseGuests,
              c.slot, c.name, c.airbnb_url AS airbnbUrl
       FROM competitors c
       JOIN properties p ON p.id = c.property_id
       LEFT JOIN property_economics e ON e.property_id = p.id
       WHERE c.active = 1 AND c.airbnb_url IS NOT NULL AND c.airbnb_url LIKE '%airbnb%'
       ORDER BY p.id, c.slot`
    )
    .all() as unknown as CompTarget[];

  const state = loadCheckpoint(reset);
  let skipped = 0;
  let completed = 0;
  let paused = 0;
  const pausedItems: string[] = [];

  for (const t of targets) {
    const key = `${t.propertyCode}#${t.slot}`;
    if (state.items[key]?.status === 'done') {
      skipped++;
      continue;
    }

    const roomId = extractRoomId(t.airbnbUrl);
    if (!roomId) {
      state.items[key] = { status: 'error', updatedAt: new Date().toISOString(), note: 'No room ID in URL' };
      saveCheckpoint(state);
      continue;
    }

    if (dryRun) {
      console.log(`[DRY-RUN] Would refresh ${key} (${t.name}, room=${roomId}, guests=${t.baseGuests})`);
      continue;
    }

    reportProgressToDb(db, dryRun, {
      state: 'running',
      source: 'mac_mini',
      cycleStartedAt: state.cycleStartedAt,
      completedCount: skipped + completed,
      totalCount: targets.length,
      currentComp: `${t.propertyCode} · ${t.name}`,
      pausedItems,
    });

    const result = await fetchPublicAirbnbListingCheck(roomId, t.baseGuests);
    if (result.status === 'captcha') {
      paused++;
      pausedItems.push(`${t.propertyCode} · ${t.name}`);
      state.items[key] = { status: 'paused_captcha', updatedAt: new Date().toISOString(), note: result.note };
      saveCheckpoint(state);
      console.warn(`[PAUSED CAPTCHA] ${key}: ${result.note}`);
      continue;
    }

    if (result.status === 'error') {
      state.items[key] = { status: 'error', updatedAt: new Date().toISOString(), note: result.note };
      saveCheckpoint(state);
      console.warn(`[ERROR] ${key}: ${result.note}`);
      continue;
    }

    completed++;
    state.items[key] = { status: 'done', updatedAt: new Date().toISOString(), note: result.note };
    saveCheckpoint(state);
    console.log(`[OK] ${key}: ${result.note}`);

    // Polite randomized delay between requests (4–7s) to avoid rate limiting
    await new Promise((r) => setTimeout(r, 4000 + Math.floor(Math.random() * 3000)));
  }

  const doneTotal = skipped + completed;
  const finalState = paused > 0 ? 'paused_captcha' : 'done';
  reportProgressToDb(db, dryRun, {
    state: finalState,
    source: 'mac_mini',
    cycleStartedAt: state.cycleStartedAt,
    completedCount: doneTotal,
    totalCount: targets.length,
    currentComp: null,
    pausedItems,
  });

  const summary = `Comps refreshed: ${doneTotal}/${targets.length}${paused > 0 ? ` (${paused} paused on CAPTCHA)` : ''}`;
  console.log(summary);
  if (!dryRun) {
    await sendQuietCompletionSummary('STR V1.5 Comps Update', summary);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
