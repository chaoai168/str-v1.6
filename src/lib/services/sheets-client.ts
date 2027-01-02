import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { autoArchiveCompletedReservations } from './staging';

export const DEFAULT_MIRROR_SHEET_ID = '1D64F9-JiSecPqgdzoZ21ZVsb5YS9RxXUorQ7uAdUDjQ';

/**
 * Exact 27 columns matching STR V1.3.4 Res_Cur / Res_Archive / Res_xxl:
 * A..S (19 cols) + AD..AK (8 cols).
 */
export const MIRROR_RESERVATION_HEADERS = [
  'Property',
  'Room',
  'Checkin',
  'Checkout',
  'Reservation No.',
  'Nights',
  'First Name',
  'Last Name',
  'OTA',
  'A',
  'C',
  'I',
  'TTL',
  'Act_TTL',
  'Act_Note',
  'Manual Notes',
  'Phone',
  'Email',
  'G_Lang',
  'Subtotal',
  'Cleaning',
  'Comm',
  'Payout',
  'Act_Clean',
  'Mgmt_Fee',
  'G_Margin',
  'GM_%',
];

function asSheetText(raw: string | null | undefined, alwaysForceText = false): string {
  const s = (raw || '').trim();
  if (!s) return '';
  if (alwaysForceText || /^[=+\-@]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function queryReservationMirrorRows(db: DatabaseSync, status: 'confirmed' | 'archived' | 'cancelled'): Array<Array<string | number>> {
  // Res_Cur and Res_xxl: closest check-in date at top (ASC); Res_Archive: most recent stay at top (DESC)
  const orderSql = status === 'archived' ? 'r.checkin DESC, r.id DESC' : 'r.checkin ASC, r.id ASC';
  const rows = db
    .prepare(
      `SELECT p.region, p.name_en AS room_name, p.code AS prop_code,
              r.checkin, r.checkout, r.reservation_no, r.beds24_ref, r.nights,
              r.guest_first, r.guest_last, r.ota,
              r.adults, r.children, r.infants, r.act_ttl, r.act_note, r.manual_notes,
              r.phone, r.email, r.guest_lang,
              r.subtotal, r.cleaning_fee, r.commission, r.payout,
              r.act_clean, r.mgmt_fee, r.margin
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.status = ?
       ORDER BY ${orderSql}`
    )
    .all(status) as Array<{
    region: string;
    room_name: string;
    prop_code: string;
    checkin: string;
    checkout: string;
    reservation_no: string;
    beds24_ref: string | null;
    nights: number;
    guest_first: string | null;
    guest_last: string | null;
    ota: string;
    adults: number;
    children: number;
    infants: number;
    act_ttl: number | null;
    act_note: string | null;
    manual_notes: string | null;
    phone: string | null;
    email: string | null;
    guest_lang: string | null;
    subtotal: number | null;
    cleaning_fee: number | null;
    commission: number | null;
    payout: number | null;
    act_clean: number | null;
    mgmt_fee: number | null;
    margin: number | null;
  }>;

  const out: Array<Array<string | number>> = [MIRROR_RESERVATION_HEADERS];
  for (const r of rows) {
    const ttl = (r.adults || 0) + (r.children || 0) + (r.infants || 0);
    const actTtl = r.act_ttl ?? (r.adults || 0) + (r.children || 0);
    const grossRev = (r.subtotal ?? 0) + (r.cleaning_fee ?? 0);
    const gmPct =
      r.margin !== null && grossRev > 0
        ? `${Math.round((r.margin / grossRev) * 1000) / 10}%`
        : '';

    out.push([
      r.room_name, // A: Property
      r.room_name, // B: Room
      r.checkin || '', // C: Checkin
      r.checkout || '', // D: Checkout
      asSheetText(r.reservation_no || r.beds24_ref || ''), // E: Reservation No.
      r.nights || 1, // F: Nights
      asSheetText(r.guest_first || ''), // G: First Name
      asSheetText(r.guest_last || ''), // H: Last Name
      r.ota || '', // I: OTA
      r.adults ?? 0, // J: A
      r.children ?? 0, // K: C
      r.infants ?? 0, // L: I
      ttl, // M: TTL
      actTtl, // N: Act_TTL
      asSheetText(r.act_note), // O: Act_Note
      asSheetText(r.manual_notes), // P: Manual Notes
      asSheetText(r.phone, true), // Q: Phone (always text so +61/+81 never triggers #ERROR!)
      asSheetText(r.email), // R: Email
      r.guest_lang || '', // S: G_Lang
      r.subtotal ?? '', // AD: Subtotal
      r.cleaning_fee ?? '', // AE: Cleaning
      r.commission ?? '', // AF: Comm
      r.payout ?? '', // AG: Payout
      r.act_clean ?? '', // AH: Act_Clean
      r.mgmt_fee ?? '', // AI: Mgmt_Fee
      r.margin ?? '', // AJ: G_Margin
      gmPct, // AK: GM_%
    ]);
  }
  return out;
}

export function buildMirrorTabPayloads(db: DatabaseSync): Array<{ title: string; values: Array<Array<string | number>> }> {
  autoArchiveCompletedReservations(db);
  return [
    { title: 'Res_Cur', values: queryReservationMirrorRows(db, 'confirmed') },
    { title: 'Res_Archive', values: queryReservationMirrorRows(db, 'archived') },
    { title: 'Res_xxl', values: queryReservationMirrorRows(db, 'cancelled') },
  ];
}

export function resolveServiceAccountPath(): string | null {
  const candidates = [
    process.env.GOOGLE_SHEETS_SA_KEY_PATH,
    path.resolve(process.cwd(), 'data/google-sheets-sa.json'),
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export async function getServiceAccountAccessToken(saPath: string): Promise<string> {
  const sa = JSON.parse(fs.readFileSync(saPath, 'utf8')) as {
    client_email: string;
    private_key: string;
    token_uri?: string;
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
      exp: nowSec + 3600,
      iat: nowSec,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const sig = signer.sign(sa.private_key, 'base64url');
  const jwt = `${header}.${claim}.${sig}`;

  const SHEETS_FETCH_TIMEOUT_MS = 25_000;

  const res = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
    signal: AbortSignal.timeout(SHEETS_FETCH_TIMEOUT_MS),
  });
  const json = (await res.json()) as { access_token?: string; error_description?: string };
  if (!res.ok || !json.access_token) {
    throw new Error(json.error_description || `Google OAuth failed (${res.status})`);
  }
  return json.access_token;
}

async function uploadTabsViaServiceAccount(
  saPath: string,
  spreadsheetId: string,
  tabs: Array<{ title: string; values: Array<Array<string | number>> }>
): Promise<void> {
  const SHEETS_FETCH_TIMEOUT_MS = 25_000;
  const token = await getServiceAccountAccessToken(saPath);
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;
  const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // 1. Inspect existing sheet titles
  const metaRes = await fetch(`${base}?fields=sheets.properties.title`, {
    headers: authHeaders,
    signal: AbortSignal.timeout(SHEETS_FETCH_TIMEOUT_MS),
  });
  if (!metaRes.ok) throw new Error(`Sheets metadata error (${metaRes.status})`);
  const metaJson = (await metaRes.json()) as { sheets?: Array<{ properties?: { title?: string } }> };
  const existingTitles = new Set((metaJson.sheets || []).map((s) => s.properties?.title || ''));

  // 2. Create any missing tabs
  const missing = tabs.filter((t) => !existingTitles.has(t.title));
  if (missing.length > 0) {
    const addRes = await fetch(`${base}:batchUpdate`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        requests: missing.map((t) => ({ addSheet: { properties: { title: t.title } } })),
      }),
      signal: AbortSignal.timeout(SHEETS_FETCH_TIMEOUT_MS),
    });
    if (!addRes.ok) throw new Error(`Sheets addSheet error (${addRes.status})`);
  }

  // 3. Clear target ranges first so deleted/archived rows never linger
  const clearRes = await fetch(`${base}/values:batchClear`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      ranges: tabs.map((t) => `'${t.title}'!A1:AA2000`),
    }),
    signal: AbortSignal.timeout(SHEETS_FETCH_TIMEOUT_MS),
  });
  if (!clearRes.ok) throw new Error(`Sheets batchClear error (${clearRes.status})`);

  // 4. Write all tab values cleanly
  const updRes = await fetch(`${base}/values:batchUpdate`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      valueInputOption: 'USER_ENTERED',
      data: tabs.map((t) => ({
        range: `'${t.title}'!A1`,
        values: t.values,
      })),
    }),
    signal: AbortSignal.timeout(SHEETS_FETCH_TIMEOUT_MS),
  });
  if (!updRes.ok) {
    const errTxt = await updRes.text();
    throw new Error(`Sheets batchUpdate error (${updRes.status}): ${errTxt.slice(0, 200)}`);
  }
}

function uploadTabsViaGsheetsCli(
  spreadsheetId: string,
  tabs: Array<{ title: string; values: Array<Array<string | number>> }>
): void {
  const infoOut = execFileSync('gsheets', ['readonly', 'info', spreadsheetId], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  for (const t of tabs) {
    if (!infoOut.includes(`- ${t.title} (`)) {
      execFileSync('gsheets', ['mutate', 'add-sheet', spreadsheetId, '--title', t.title], {
        encoding: 'utf8',
        timeout: 20_000,
      });
    }
  }
  const tmpBatchPath = path.resolve(process.cwd(), 'data/exports/mirror-batch.json');
  fs.mkdirSync(path.dirname(tmpBatchPath), { recursive: true });
  fs.writeFileSync(
    tmpBatchPath,
    JSON.stringify(
      {
        valueInputOption: 'USER_ENTERED',
        data: tabs.map((t) => ({ range: `'${t.title}'!A1`, values: t.values })),
      },
      null,
      2
    )
  );
  // Clear ranges first to prevent stale trailing rows
  for (const t of tabs) {
    try {
      execFileSync('gsheets', ['mutate', 'clear', spreadsheetId, `'${t.title}'!A1:AA2000`], {
        encoding: 'utf8',
        timeout: 20_000,
      });
    } catch {
      // non-fatal if clear subcommand unavailable
    }
  }
  execFileSync('gsheets', ['mutate', 'batch', spreadsheetId, '-f', tmpBatchPath], {
    encoding: 'utf8',
    timeout: 45_000,
  });
}

export async function uploadSheetsTabs(
  spreadsheetId: string,
  tabs: Array<{ title: string; values: Array<Array<string | number>> }>
): Promise<{ method: 'service_account' | 'gsheets_cli' | 'skipped'; detail: string }> {
  const saPath = resolveServiceAccountPath();
  if (saPath) {
    await uploadTabsViaServiceAccount(saPath, spreadsheetId, tabs);
    return { method: 'service_account', detail: `Uploaded ${tabs.length} tab(s) via Google Service Account` };
  }

  try {
    execFileSync('which', ['gsheets'], { stdio: 'ignore' });
    uploadTabsViaGsheetsCli(spreadsheetId, tabs);
    return { method: 'gsheets_cli', detail: `Uploaded ${tabs.length} tab(s) via gsheets CLI` };
  } catch {
    return {
      method: 'skipped',
      detail: 'No Google Sheets credentials configured on this host (add data/google-sheets-sa.json or gsheets CLI)',
    };
  }
}
