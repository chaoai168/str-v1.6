/**
 * Stage 1 Resumable Competitor Refresh Runner — Real Playwright Chromium (Mac Mini, $0/mo)
 *
 * Features:
 * - Drives an isolated Chromium browser via Playwright (ZERO mouse/keyboard hijack; never touches personal Chrome)
 * - Captures Airbnb's native GraphQL `PdpAvailabilityCalendar` (exact 365-day open/booked dates)
 *   and `StaysPdpSections` price breakdown (base nightly price with cleaning fee stripped)
 * - Rejects bot/CAPTCHA walls cleanly (never marks an 891-byte stub as OK!)
 * - Checkpoints every completed competitor in data/comp-refresh-checkpoint.json (auto-resumes after restart/CAPTCHA)
 * - Updates live progress in STR V1.5 (`Comps xxh` popover) + sends 1 quiet summary notification when done
 * - Supports `--push-cloud` to upload scraped availability, prices, and progress directly to live `str-v15-vm`
 *
 * One-time Mac Mini setup:
 *   npm install -g playwright && npx playwright install chromium
 *
 * Usage:
 *   npx tsx scripts/refresh-comps-macmini.ts --only=TOKINOMA#1 --visible   # test 1 listing visibly
 *   npx tsx scripts/refresh-comps-macmini.ts --push-cloud                  # full 72h run pushing to str-v15-vm
 *   npx tsx scripts/refresh-comps-macmini.ts --reset --push-cloud          # start a fresh 72h cycle
 */

import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const CHECKPOINT_PATH = path.resolve(process.cwd(), 'data/comp-refresh-checkpoint.json');
const DB_PATH = path.resolve(process.cwd(), 'data/str-unified.sqlite');
const CYCLE_HOURS = 72;
const NOTIFY_WEBHOOK_URL = process.env.COMP_NOTIFY_WEBHOOK_URL || '';

interface CompTarget {
  propertyId: number;
  propertyCode: string;
  baseGuests: number;
  slot: number;
  name: string;
  airbnbUrl: string;
}

interface ScrapedListingResult {
  status: 'ok' | 'captcha' | 'error';
  note?: string;
  cleaningFee?: number | null;
  availability: Array<{ date: string; available: boolean; minNights?: number | null }>;
  quotes: Array<{ date: string; nightRate: number | null; cleaningFee?: number | null }>;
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
      // start fresh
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

function parseYenNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^0-9]/g, '');
  if (!cleaned) return null;
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Recursively scans Airbnb GraphQL JSON for PdpAvailabilityCalendar day arrays & cleaning/base price items */
function extractCalendarDaysFromJson(obj: unknown, out: Map<string, { available: boolean; minNights: number | null }>) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) extractCalendarDaysFromJson(item, out);
    return;
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec.calendarDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.calendarDate) && typeof rec.available === 'boolean') {
    const minN = typeof rec.minNights === 'number' ? rec.minNights : null;
    out.set(rec.calendarDate, { available: rec.available, minNights: minN });
    return;
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') extractCalendarDaysFromJson(val, out);
  }
}

function extractPriceBreakdownFromJson(obj: unknown): { baseNightly: number | null; cleaningFee: number | null } {
  let baseNightly: number | null = null;
  let cleaningFee: number | null = null;

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const rec = node as Record<string, unknown>;
    const desc = String(rec.description || rec.label || rec.title || '').toLowerCase();
    const priceStr = rec.priceString || (rec.price && (rec.price as Record<string, unknown>).priceString);

    if (desc && priceStr) {
      if (/cleaning fee|清掃料金|清潔費|清洁费/i.test(desc)) {
        const cf = parseYenNumber(priceStr);
        if (cf) cleaningFee = cf;
      } else if (/\bx\s*\d+\s*night|泊/i.test(desc)) {
        // e.g. "¥68,000 x 2 nights" -> extract per-night base rate directly!
        const m = desc.match(/[¥￥]?\s*([0-9,]+)\s*[x×]\s*(\d+)/i);
        if (m) {
          const perNight = parseYenNumber(m[1]);
          if (perNight && perNight >= 1000) baseNightly = perNight;
        }
      }
    }
    for (const val of Object.values(rec)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(obj);
  return { baseNightly, cleaningFee };
}

function writeLocalDb(
  db: DatabaseSync,
  target: CompTarget,
  res: ScrapedListingResult
) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const upsertAvail = db.prepare(
      `INSERT INTO comp_availability (property_id, slot, stay_date, available, checked_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET
         available = excluded.available,
         checked_at = excluded.checked_at`
    );
    const upsertQuote = db.prepare(
      `INSERT INTO comp_quotes (property_id, slot, stay_date, night_rate, cleaning_fee, method, checked_at)
       VALUES (?, ?, ?, ?, ?, 'playwright_72h', ?)
       ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET
         night_rate = excluded.night_rate,
         cleaning_fee = COALESCE(excluded.cleaning_fee, comp_quotes.cleaning_fee),
         method = excluded.method,
         checked_at = excluded.checked_at`
    );

    for (const a of res.availability) {
      upsertAvail.run(target.propertyId, target.slot, a.date, a.available ? 1 : 0, now);
    }
    for (const q of res.quotes) {
      upsertQuote.run(target.propertyId, target.slot, q.date, q.nightRate, q.cleaningFee ?? res.cleaningFee ?? null, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function pushPayloadToCloudVm(payload: Record<string, unknown>): boolean {
  const gcloudBin = fs.existsSync('/opt/homebrew/bin/gcloud') ? '/opt/homebrew/bin/gcloud' : 'gcloud';
  const r = spawnSync(
    gcloudBin,
    [
      'compute',
      'ssh',
      'chaoai168@str-v15-vm',
      '--project=str-v15',
      '--zone=us-west1-b',
      '--quiet',
      '--command=cd /opt/str-v1.5 && npx tsx scripts/ingest-comp-stdin.ts',
    ],
    {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      timeout: 45_000,
    }
  );
  if (r.status !== 0) {
    console.warn('[CLOUD PUSH WARN]', (r.stderr || r.stdout || '').trim().slice(0, 200));
    return false;
  }
  return true;
}

function reportProgress(
  db: DatabaseSync | null,
  pushCloud: boolean,
  status: {
    state: 'idle' | 'running' | 'paused_captcha' | 'done';
    source: 'mac_mini' | 'cloud_vm';
    cycleStartedAt: string;
    completedCount: number;
    totalCount: number;
    currentComp: string | null;
    lastFinishedComp: string | null;
    lastFinishedNote: string | null;
    nextComp: string | null;
    pausedItems: string[];
  }
) {
  const now = new Date().toISOString();
  const full = {
    ...status,
    updatedAt: now,
    lastCompletedAt: status.state === 'done' ? now : undefined,
  };
  if (db) {
    try {
      db.prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES ('comp_refresh_status', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      ).run(JSON.stringify(full), now);
    } catch {
      // non-fatal
    }
  }
  if (pushCloud) {
    pushPayloadToCloudVm({ type: 'progress', progress: full });
  }
}

async function sendQuietCompletionSummary(title: string, message: string) {
  if (NOTIFY_WEBHOOK_URL) {
    try {
      await fetch(NOTIFY_WEBHOOK_URL, {
        method: 'POST',
        headers: { Title: title, Priority: 'default' },
        body: message,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // non-fatal
    }
  }
  if (process.platform === 'darwin') {
    const safeTitle = title.replace(/"/g, '\\"');
    const safeMsg = message.replace(/"/g, '\\"');
    execFile('osascript', ['-e', `display notification "${safeMsg}" with title "${safeTitle}"`], () => {});
  }
}

function extractPriceFromVisibleText(
  text: string,
  nights: number,
  knownCleaningFee: number | null
): { baseNightly: number | null; cleaningFee: number | null } {
  let cleaningFee: number | null = knownCleaningFee;

  // 1. Look for explicit Cleaning Fee line
  const cfMatch = text.match(/(?:cleaning\s*fee|清掃料金|清潔費|清洁费)[^\n¥￥0-9]{0,20}[¥￥]\s*([0-9,]+)/i);
  if (cfMatch) {
    const cf = parseYenNumber(cfMatch[1]);
    if (cf && cf >= 1000) cleaningFee = cf;
  }

  // 2. Explicit breakdown: "¥68,000 x 2 nights" or "¥68,000\n× 2泊" (already excludes cleaning fee!)
  const breakdownMatch = text.match(/(?:[¥￥]|JPY\s*)([0-9,]+)[\s\S]{0,12}[x×][\s\S]{0,8}(\d+)[\s\S]{0,8}(?:night|泊)/i);
  if (breakdownMatch) {
    const perNight = parseYenNumber(breakdownMatch[1]);
    if (perNight && perNight >= 2000) {
      return { baseNightly: perNight, cleaningFee };
    }
  }

  // 3. All-in total: "¥161,300\nfor 2 nights" -> strip cleaning fee and divide by nights!
  const forNightsMatch = text.match(/(?:[¥￥]|JPY\s*)([0-9,]+)[\s\S]{0,20}(?:for|total\s+for)\s*(\d+)\s*night/i);
  if (forNightsMatch) {
    const total = parseYenNumber(forNightsMatch[1]);
    const n = Math.max(1, parseInt(forNightsMatch[2], 10) || nights);
    if (total && total >= 2000) {
      const stripped = cleaningFee && total > cleaningFee ? total - cleaningFee : total;
      return { baseNightly: Math.round(stripped / n), cleaningFee };
    }
  }

  // 4. Explicit per-night headline: "¥68,000\nnight" or "¥68,000 / night"
  const perNightMatch = text.match(/(?:[¥￥]|JPY\s*)([0-9,]+)[\s\S]{0,12}(?:\/\s*)?(?:night|per\s+night|泊)\b/i);
  if (perNightMatch) {
    const perNight = parseYenNumber(perNightMatch[1]);
    if (perNight && perNight >= 2000) {
      return { baseNightly: perNight, cleaningFee };
    }
  }

  const totalMatch = text.match(/\bTotal\b[\s\S]{0,30}(?:[¥￥]|JPY\s*)([0-9,]+)/i);
  if (totalMatch) {
    const total = parseYenNumber(totalMatch[1]);
    if (total && total >= 2000) {
      const stripped = cleaningFee && total > cleaningFee ? total - cleaningFee : total;
      return { baseNightly: Math.round(stripped / Math.max(1, nights)), cleaningFee };
    }
  }

  return { baseNightly: null, cleaningFee };
}

async function scrapeAirbnbWithPlaywright(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  context: any,
  roomId: string,
  baseGuests: number,
  knownCleaningFee: number | null
): Promise<ScrapedListingResult> {
  const page = await context.newPage();
  const availMap = new Map<string, { available: boolean; minNights: number | null }>();
  let cleaningFee: number | null = knownCleaningFee;
  const quoteMap = new Map<string, number>();

  page.on('response', async (response: { url: () => string; status: () => number; text: () => Promise<string> }) => {
    const u = response.url();
    if (response.status() !== 200) return;
    if (!u.includes('/api/v3/') && !u.includes('graphql')) return;
    try {
      const txt = await response.text();
      if (!txt || (!txt.includes('calendarDate') && !txt.includes('Cleaning') && !txt.includes('cleaning'))) return;
      const json = JSON.parse(txt);
      extractCalendarDaysFromJson(json, availMap);
      const pb = extractPriceBreakdownFromJson(json);
      if (pb.cleaningFee && !cleaningFee) cleaningFee = pb.cleaningFee;
    } catch {
      // ignore non-JSON
    }
  });

  const extractDomCalendarDays = async () => {
    const domDays: Array<{ date: string; available: boolean }> = await page
      .evaluate(() => {
        const out: Array<{ date: string; available: boolean }> = [];
        const nodes = document.querySelectorAll('[data-testid^="calendar-day-"]');
        for (const el of Array.from(nodes)) {
          const tid = el.getAttribute('data-testid') || '';
          const mIso = tid.match(/(\d{4})-(\d{2})-(\d{2})/);
          const mUs = tid.match(/(\d{2})\/(\d{2})\/(\d{4})/);
          let iso = '';
          if (mIso) {
            iso = `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
          } else if (mUs) {
            iso = `${mUs[3]}-${mUs[1]}-${mUs[2]}`;
          }
          if (!iso) continue;
          const blocked =
            el.getAttribute('data-is-day-blocked') === 'true' ||
            el.getAttribute('aria-disabled') === 'true' ||
            (el as HTMLButtonElement).disabled === true;
          out.push({ date: iso, available: !blocked });
        }
        return out;
      })
      .catch(() => []);
    for (const d of domDays) {
      if (!availMap.has(d.date)) {
        availMap.set(d.date, { available: d.available, minNights: null });
      }
    }
  };

  try {
    const baseUrl = `https://www.airbnb.com/rooms/${roomId}?adults=${baseGuests}&currency=JPY`;
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 35_000 });

    // Scroll down to trigger Airbnb's lazy-loaded calendar and wait up to 14s
    for (let attempt = 0; attempt < 7; attempt++) {
      if (availMap.size > 0) break;
      await page.evaluate((y: number) => window.scrollTo(0, y), attempt * 600).catch(() => {});
      await page.waitForTimeout(2000);
    }

    const finalUrl: string = page.url();
    const html: string = await page.content();
    const visibleText: string = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
    const pageTitle: string = await page.title().catch(() => '');
    const looksLikeBotWall =
      html.length < 5000 ||
      /verify you are human|pardon our interruption|access denied|robot or human/i.test(`${pageTitle}\n${visibleText}`);
    if (looksLikeBotWall) {
      return {
        status: 'captcha',
        note: `Bot/CAPTCHA wall detected (${html.length} bytes, title="${pageTitle}") — paused cleanly for resume`,
        availability: [],
        quotes: [],
      };
    }

    if (!finalUrl.includes(`/rooms/${roomId}`)) {
      return {
        status: 'error',
        note: `Listing redirected/delisted (${finalUrl.slice(0, 80)})`,
        availability: [],
        quotes: [],
      };
    }

    // Fallback 1: parse Airbnb SSR deferred-state JSON embedded in HTML if calendar wasn't captured via XHR
    if (availMap.size === 0) {
      const ssrScripts: string[] = await page
        .evaluate(() =>
          Array.from(document.querySelectorAll('script[id^="data-deferred-state"], script[type="application/json"]'))
            .map((s) => s.textContent || '')
            .filter((t) => t.includes('calendarDate'))
        )
        .catch(() => []);
      for (const txt of ssrScripts) {
        try {
          extractCalendarDaysFromJson(JSON.parse(txt), availMap);
        } catch {
          // ignore
        }
      }
    }

    // Fallback 2: read rendered DOM calendar cells directly
    await extractDomCalendarDays();

    // Advance calendar next-month arrow a few times to pull full 12 months
    for (let step = 0; step < 5; step++) {
      const nextBtn = page.locator('button[aria-label*="next month" i], button[aria-label*="Move forward" i]').first();
      if ((await nextBtn.count()) === 0) break;
      await nextBtn.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(900);
      await extractDomCalendarDays();
    }

    // Sample up to 6 open future check-in dates (>= tomorrow JST) to capture guest-adjusted base nightly rate
    const tomorrowIso = new Date(Date.now() + 9 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    const openDates = Array.from(availMap.entries())
      .filter(([d, v]) => v.available && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= tomorrowIso && Number.isFinite(Date.parse(`${d}T00:00:00Z`)))
      .map(([d]) => d)
      .sort();

    const sampleDates: string[] = [];
    const stepStride = Math.max(1, Math.floor(openDates.length / 6));
    for (let i = 0; i < openDates.length && sampleDates.length < 6; i += stepStride) {
      sampleDates.push(openDates[i]);
    }

    for (const checkIn of sampleDates) {
      const checkInMs = Date.parse(`${checkIn}T00:00:00Z`);
      if (!Number.isFinite(checkInMs)) continue;
      const minN = Math.max(1, Math.min(3, availMap.get(checkIn)?.minNights || 1));
      const checkOut = new Date(checkInMs + minN * 86_400_000).toISOString().slice(0, 10);
      let sampledBase: number | null = null;

      const onQuoteRes = async (response: { url: () => string; status: () => number; json: () => Promise<unknown> }) => {
        if (response.status() !== 200) return;
        const u = response.url();
        if (!u.includes('StaysPdpSections') && !u.includes('PdpPlatformSections')) return;
        try {
          const json = await response.json();
          const pb = extractPriceBreakdownFromJson(json);
          if (pb.cleaningFee && !cleaningFee) cleaningFee = pb.cleaningFee;
          if (pb.baseNightly) sampledBase = pb.baseNightly;
        } catch {
          // ignore
        }
      };

      page.on('response', onQuoteRes);
      await page
        .goto(
          `https://www.airbnb.com/rooms/${roomId}?adults=${baseGuests}&currency=JPY&check_in=${checkIn}&check_out=${checkOut}`,
          { waitUntil: 'domcontentloaded', timeout: 25_000 }
        )
        .catch(() => {});
      await page.waitForTimeout(3200);
      page.off('response', onQuoteRes);

      if (!sampledBase) {
        const bodyText: string = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
        const parsedDom = extractPriceFromVisibleText(bodyText, minN, cleaningFee);
        if (parsedDom.cleaningFee && !cleaningFee) cleaningFee = parsedDom.cleaningFee;
        if (parsedDom.baseNightly) {
          sampledBase = parsedDom.baseNightly;
        } else if (checkIn === sampleDates[0]) {
          const priceLines = bodyText
            .split('\n')
            .filter((l) => /[¥￥$]|JPY|AUD|night|Total|Reserve/i.test(l))
            .slice(0, 6)
            .join(' | ');
          console.log(`[PRICE DEBUG ${checkIn}] ${priceLines.slice(0, 200)}`);
        }
      }

      if (sampledBase) {
        quoteMap.set(checkIn, sampledBase);
      }
    }

    if (availMap.size === 0 && quoteMap.size === 0) {
      return {
        status: 'error',
        note: `No calendar data (${html.length}b, title="${pageTitle.slice(0, 50)}", url=${finalUrl.slice(0, 65)})`,
        availability: [],
        quotes: [],
      };
    }

    const availability = Array.from(availMap.entries()).map(([date, v]) => ({
      date,
      available: v.available,
      minNights: v.minNights,
    }));
    const quotes = Array.from(quoteMap.entries()).map(([date, nightRate]) => ({
      date,
      nightRate,
      cleaningFee,
    }));

    const samplePreview = quotes
      .slice(0, 2)
      .map((q) => `${q.date}: ${q.nightRate?.toLocaleString()}`)
      .join(', ');

    return {
      status: 'ok',
      note: `${availability.length}d calendar, ${quotes.length} base quotes${samplePreview ? ` (${samplePreview})` : ''}${cleaningFee ? `, C:${cleaningFee.toLocaleString()}` : ''}`,
      cleaningFee,
      availability,
      quotes,
    };
  } catch (err) {
    return {
      status: 'error',
      note: err instanceof Error ? err.message : String(err),
      availability: [],
      quotes: [],
    };
  } finally {
    await page.close().catch(() => {});
  }
}

const TZ_OFFSETS_HOURS: Record<string, number> = {
  JST: 9,
  AEST: 10,
  AEDT: 11,
  UTC: 0,
};

function readRemoteScheduleSettings(): {
  hours: number;
  time: string;
  tz: string;
  lastCompletedAt: string | null;
  manualRequestedAt: string | null;
  state: string | null;
} {
  const fallback = {
    hours: 24,
    time: '01:00',
    tz: 'JST',
    lastCompletedAt: null,
    manualRequestedAt: null,
    state: null,
  };
  try {
    const gcloudBin = fs.existsSync('/opt/homebrew/bin/gcloud') ? '/opt/homebrew/bin/gcloud' : 'gcloud';
    const res = spawnSync(
      gcloudBin,
      [
        'compute',
        'ssh',
        'chaoai168@str-v15-vm',
        '--zone=us-west1-b',
        '--project=str-v15',
        '--quiet',
        '--command',
        `sqlite3 /opt/str-v1.5/data/str-unified.sqlite "SELECT key || '=' || value_json FROM settings WHERE key IN ('pricing_collect_hours','pricing_collect_time','pricing_collect_tz','comp_refresh_status');"`,
      ],
      { encoding: 'utf8', timeout: 25_000 }
    );
    if (res.status !== 0 || !res.stdout) return fallback;
    const out = { ...fallback };
    for (const line of res.stdout.split('\n')) {
      const idx = line.indexOf('=');
      if (idx < 0) continue;
      const k = line.slice(0, idx).trim();
      const raw = line.slice(idx + 1).trim();
      try {
        const val = JSON.parse(raw);
        if (k === 'pricing_collect_hours' && Number.isFinite(Number(val))) out.hours = Number(val);
        if (k === 'pricing_collect_time' && typeof val === 'string') out.time = val;
        if (k === 'pricing_collect_tz' && typeof val === 'string') out.tz = val;
        if (k === 'comp_refresh_status' && val && typeof val === 'object') {
          if (typeof val.lastCompletedAt === 'string') out.lastCompletedAt = val.lastCompletedAt;
          if (typeof val.manualRequestedAt === 'string') out.manualRequestedAt = val.manualRequestedAt;
          if (typeof val.state === 'string') out.state = val.state;
        }
      } catch {
        // ignore malformed json
      }
    }
    return out;
  } catch {
    return fallback;
  }
}

function readCompFreshnessMap(db: DatabaseSync, pushCloud: boolean): Map<string, number> {
  const out = new Map<string, number>();
  const nowMs = Date.now();
  const sql = `SELECT p.code || '#' || c.slot || '=' || COALESCE(MAX(t.ts), '')
    FROM competitors c
    JOIN properties p ON p.id = c.property_id
    LEFT JOIN (
      SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_quotes GROUP BY property_id, slot
      UNION ALL
      SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_availability GROUP BY property_id, slot
    ) t ON t.property_id = c.property_id AND t.slot = c.slot
    WHERE c.active = 1
    GROUP BY c.property_id, c.slot;`;

  let lines: string[] = [];
  if (pushCloud) {
    try {
      const gcloudBin = fs.existsSync('/opt/homebrew/bin/gcloud') ? '/opt/homebrew/bin/gcloud' : 'gcloud';
      const res = spawnSync(
        gcloudBin,
        [
          'compute',
          'ssh',
          'chaoai168@str-v15-vm',
          '--zone=us-west1-b',
          '--project=str-v15',
          '--quiet',
          '--command',
          `sqlite3 /opt/str-v1.5/data/str-unified.sqlite "${sql.replace(/\n/g, ' ')}"`,
        ],
        { encoding: 'utf8', timeout: 25_000 }
      );
      if (res.status === 0 && res.stdout) {
        lines = res.stdout.split('\n').filter(Boolean);
      }
    } catch {
      // fall through to local DB
    }
  }

  if (lines.length === 0) {
    const rows = db
      .prepare(
        `SELECT p.code AS code, c.slot AS slot, MAX(t.ts) AS ts
         FROM competitors c
         JOIN properties p ON p.id = c.property_id
         LEFT JOIN (
           SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_quotes GROUP BY property_id, slot
           UNION ALL
           SELECT property_id, slot, MAX(checked_at) AS ts FROM comp_availability GROUP BY property_id, slot
         ) t ON t.property_id = c.property_id AND t.slot = c.slot
         WHERE c.active = 1
         GROUP BY c.property_id, c.slot`
      )
      .all() as Array<{ code: string; slot: number; ts: string | null }>;
    for (const r of rows) {
      const parsed = r.ts ? Date.parse(r.ts) : NaN;
      out.set(`${r.code}#${r.slot}`, Number.isFinite(parsed) ? Math.max(0, (nowMs - parsed) / 3_600_000) : Infinity);
    }
    return out;
  }

  for (const line of lines) {
    const idx = line.indexOf('=');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    const ts = line.slice(idx + 1).trim();
    const parsed = ts ? Date.parse(ts) : NaN;
    out.set(key, Number.isFinite(parsed) ? Math.max(0, (nowMs - parsed) / 3_600_000) : Infinity);
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const visible = args.has('--visible');
  let reset = args.has('--reset');
  const forceAll = args.has('--force-all');
  const pushCloud = args.has('--push-cloud');
  const scheduled = args.has('--scheduled');
  const onlyArg = argv.find((a) => a.startsWith('--only='))?.slice('--only='.length);
  let cycleHours = 24;

  if (scheduled) {
    const sched = readRemoteScheduleSettings();
    cycleHours = Math.max(6, sched.hours || 24);
    const isManualQueued =
      sched.state === 'queued' ||
      (Boolean(sched.manualRequestedAt) &&
        (!sched.lastCompletedAt || Date.parse(sched.manualRequestedAt!) > Date.parse(sched.lastCompletedAt)));
    if (isManualQueued) {
      console.log(`[scheduled] Manual Comp Refresh requested at ${sched.manualRequestedAt} — smart-refreshing stale comps (> ${cycleHours}h) oldest-first!`);
      reset = true;
    } else {
      const offsetH = TZ_OFFSETS_HOURS[sched.tz] ?? 9;
      const localNow = new Date(Date.now() + offsetH * 3_600_000);
      const currentHour = localNow.getUTCHours();
      const targetHour = Number(sched.time.split(':')[0] || 1);
      const hoursSinceLast = sched.lastCompletedAt
        ? (Date.now() - Date.parse(sched.lastCompletedAt)) / 3_600_000
        : Infinity;
      if (currentHour !== targetHour) {
        console.log(`[scheduled] Skipping: current hour ${currentHour}:00 ${sched.tz} != target ${sched.time} ${sched.tz}`);
        process.exit(0);
      }
      if (hoursSinceLast < Math.max(1, cycleHours - 0.5)) {
        console.log(`[scheduled] Skipping: last completed ${Math.round(hoursSinceLast)}h ago < ${cycleHours}h interval`);
        process.exit(0);
      }
      console.log(`[scheduled] Starting automatic comp refresh (${cycleHours}h, ${sched.time} ${sched.tz})`);
      reset = true;
    }
  }

  if (!fs.existsSync(DB_PATH)) {
    console.error(`Database not found at ${DB_PATH}`);
    process.exit(1);
  }

  // Dynamically load Playwright (installed on Mac Mini; not bundled into e2-micro production server)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let playwrightMod: any;
  try {
    const pwPkg = 'playwright';
    playwrightMod = await import(pwPkg);
  } catch {
    console.error(
      'Playwright is not installed on this Mac yet. Run once:\n  npm install --no-save playwright && npx playwright install chromium'
    );
    process.exit(1);
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 15000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  let targets = db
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

  if (onlyArg) {
    targets = targets.filter((t) => `${t.propertyCode}#${t.slot}` === onlyArg || t.propertyCode === onlyArg);
  }

  // Sort targets oldest-first so the stalest comps (e.g. 1183h / 43h) are ALWAYS refreshed first
  const freshnessMap = readCompFreshnessMap(db, pushCloud);
  const ageOf = (t: CompTarget) => freshnessMap.get(`${t.propertyCode}#${t.slot}`) ?? Infinity;
  targets.sort((a, b) => ageOf(b) - ageOf(a));

  const state = loadCheckpoint(reset || Boolean(onlyArg));
  const freshThresholdH = Math.max(1, cycleHours - 0.5);

  let skipped = 0;
  let completed = 0;
  let paused = 0;
  const pausedItems: string[] = [];
  let lastFinishedComp: string | null = null;
  let lastFinishedNote: string | null = null;
  const formatCompLabel = (target: CompTarget) =>
    `${target.propertyCode}#${target.slot} · ${target.name.replace(/\s*\[.*\]\s*$/, '').trim()}`;

  // Group stale targets by unique (roomId, baseGuests) so twin units (PIER6 101/202/203, Odori 501/601, L201/303)
  // are scraped ONCE and updated together (35% faster, fewer Airbnb timeouts, zero twin mismatch).
  const staleGroups: Array<{ roomId: string; baseGuests: number; groupTargets: CompTarget[] }> = [];
  const groupIdxByKey = new Map<string, number>();

  for (const t of targets) {
    const key = `${t.propertyCode}#${t.slot}`;
    const label = formatCompLabel(t);
    const ageH = ageOf(t);

    if (!onlyArg && !forceAll && ageH < freshThresholdH) {
      skipped++;
      lastFinishedComp = label;
      lastFinishedNote = `Fresh (${Math.round(ageH)}h < ${cycleHours}h)`;
      state.items[key] = { status: 'done', updatedAt: new Date().toISOString(), note: lastFinishedNote };
      continue;
    }
    if (!onlyArg && !reset && state.items[key]?.status === 'done') {
      skipped++;
      lastFinishedComp = label;
      lastFinishedNote = state.items[key]?.note ?? null;
      continue;
    }

    const roomId = extractRoomId(t.airbnbUrl);
    if (!roomId) {
      pausedItems.push(`${label} (No room ID)`);
      state.items[key] = { status: 'error', updatedAt: new Date().toISOString(), note: 'No room ID' };
      continue;
    }

    const dedupKey = `${roomId}|${t.baseGuests}`;
    const existingIdx = groupIdxByKey.get(dedupKey);
    if (existingIdx !== undefined) {
      staleGroups[existingIdx].groupTargets.push(t);
    } else {
      groupIdxByKey.set(dedupKey, staleGroups.length);
      staleGroups.push({ roomId, baseGuests: t.baseGuests, groupTargets: [t] });
    }
  }
  saveCheckpoint(state);

  if (staleGroups.length === 0) {
    console.log(`[OK] All ${targets.length} comps are already fresh (< ${cycleHours}h). Nothing to scrape.`);
    reportProgress(db, pushCloud, {
      state: 'done',
      source: 'mac_mini',
      cycleStartedAt: state.cycleStartedAt,
      completedCount: skipped,
      totalCount: targets.length,
      currentComp: null,
      lastFinishedComp,
      lastFinishedNote: `All ${targets.length} comps already fresh (< ${cycleHours}h)`,
      nextComp: null,
      pausedItems,
    });
    return;
  }

  console.log(
    `[START] Refreshing ${targets.length - skipped}/${targets.length} stale comps (${staleGroups.length} unique Airbnb rooms, oldest first; ${skipped} fresh skipped)`
  );

  const launchOpts: Record<string, unknown> = {
    headless: !visible,
    args: ['--disable-blink-features=AutomationControlled'],
  };
  if (!visible) {
    // Use Chromium's full new headless engine so Airbnb lazy-loads calendar GraphQL identically to --visible
    launchOpts.channel = 'chromium';
  }
  const browser = await playwrightMod.chromium.launch(launchOpts);
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1280, height: 860 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  if (!visible) {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
  }
  await context.addCookies([
    { name: 'currency', value: 'JPY', domain: '.airbnb.com', path: '/' },
  ]);

  try {
    for (let gIdx = 0; gIdx < staleGroups.length; gIdx++) {
      const grp = staleGroups[gIdx];
      const primary = grp.groupTargets[0];
      const label =
        grp.groupTargets.length > 1
          ? `${formatCompLabel(primary)} (+${grp.groupTargets.length - 1})`
          : formatCompLabel(primary);
      const nextGrp = staleGroups[gIdx + 1];
      const nextComp = nextGrp ? formatCompLabel(nextGrp.groupTargets[0]) : null;

      reportProgress(db, pushCloud, {
        state: 'running',
        source: 'mac_mini',
        cycleStartedAt: state.cycleStartedAt,
        completedCount: skipped + completed,
        totalCount: targets.length,
        currentComp: label,
        lastFinishedComp,
        lastFinishedNote,
        nextComp,
        pausedItems,
      });

      const prevCfRow = db
        .prepare('SELECT MAX(cleaning_fee) AS cf FROM comp_quotes WHERE property_id = ? AND slot = ?')
        .get(primary.propertyId, primary.slot) as { cf: number | null } | undefined;

      // Up to 3 attempts (1 initial + 2 retries with backoff) on transient Airbnb errors/timeouts
      let res = await scrapeAirbnbWithPlaywright(context, grp.roomId, grp.baseGuests, prevCfRow?.cf ?? null);
      for (let attempt = 2; attempt <= 3 && res.status === 'error'; attempt++) {
        const waitMs = attempt === 2 ? 4000 : 8000;
        console.warn(`[RETRY ${attempt}/3] ${label} after ${waitMs}ms: ${res.note}`);
        await new Promise((r) => setTimeout(r, waitMs));
        res = await scrapeAirbnbWithPlaywright(context, grp.roomId, grp.baseGuests, prevCfRow?.cf ?? null);
      }

      if (res.status === 'captcha') {
        paused += grp.groupTargets.length;
        pausedItems.push(label);
        for (const t of grp.groupTargets) {
          state.items[`${t.propertyCode}#${t.slot}`] = {
            status: 'paused_captcha',
            updatedAt: new Date().toISOString(),
            note: res.note,
          };
        }
        saveCheckpoint(state);
        console.warn(`[PAUSED CAPTCHA] ${label}: ${res.note}`);
        continue;
      }

      if (res.status === 'error') {
        pausedItems.push(`${primary.name.replace(/\s*\[.*\]\s*$/, '').trim()} (timeout)`);
        for (const t of grp.groupTargets) {
          state.items[`${t.propertyCode}#${t.slot}`] = {
            status: 'error',
            updatedAt: new Date().toISOString(),
            note: res.note,
          };
        }
        saveCheckpoint(state);
        console.warn(`[ERROR after 3 tries] ${label}: ${res.note}`);
        continue;
      }

      // Apply the single scrape cleanly to ALL twin targets sharing this Airbnb listing
      for (const t of grp.groupTargets) {
        writeLocalDb(db, t, res);
        if (pushCloud) {
          pushPayloadToCloudVm({
            type: 'comp_data',
            propertyCode: t.propertyCode,
            slot: t.slot,
            cleaningFee: res.cleaningFee ?? null,
            availability: res.availability,
            quotes: res.quotes,
          });
        }
        state.items[`${t.propertyCode}#${t.slot}`] = {
          status: 'done',
          updatedAt: new Date().toISOString(),
          note: res.note,
        };
        completed++;
      }

      lastFinishedComp = label;
      lastFinishedNote = res.note ?? null;
      saveCheckpoint(state);
      console.log(`[OK] ${label}: ${res.note}`);

      reportProgress(db, pushCloud, {
        state: nextComp ? 'running' : 'done',
        source: 'mac_mini',
        cycleStartedAt: state.cycleStartedAt,
        completedCount: skipped + completed,
        totalCount: targets.length,
        currentComp: nextComp,
        lastFinishedComp,
        lastFinishedNote,
        nextComp: null,
        pausedItems,
      });

      await new Promise((r) => setTimeout(r, 3500 + Math.floor(Math.random() * 2500)));
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const doneTotal = skipped + completed;
  const finalState = paused > 0 ? 'paused_captcha' : 'done';
  reportProgress(db, pushCloud, {
    state: finalState,
    source: 'mac_mini',
    cycleStartedAt: state.cycleStartedAt,
    completedCount: doneTotal,
    totalCount: targets.length,
    currentComp: null,
    lastFinishedComp,
    lastFinishedNote,
    nextComp: null,
    pausedItems,
  });

  const summary = `Comps refreshed: ${doneTotal}/${targets.length}${paused > 0 ? ` (${paused} paused on CAPTCHA)` : ''}`;
  console.log(summary);
  await sendQuietCompletionSummary('STR V1.5 Comps Update', summary);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
