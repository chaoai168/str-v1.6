import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db';
import { STAGE_KEYS, TEMPLATE_KEYS, type MessageLang, type StageKey, type TemplateKey } from '../types';
import { resolveGuestLanguage } from './staging';

/** Full RFC-4180 CSV parser supporting quoted multiline fields. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Exact owner-approved 14 short unit names and regions (Shirakaba = Otaru). */
export const CANONICAL_UNITS: Array<{
  code: string;
  name_en: string;
  name_ja: string;
  region: string;
  b24PropId: string;
  b24RoomId: string;
}> = [
  { code: 'LARC201', name_en: "L'Arc 201", name_ja: 'ラルク 201', region: 'Sapporo', b24PropId: '358360', b24RoomId: '740185' },
  { code: 'LARC202', name_en: "L'Arc 202", name_ja: 'ラルク 202', region: 'Sapporo', b24PropId: '358360', b24RoomId: '740186' },
  { code: 'LARC203', name_en: "L'Arc 203", name_ja: 'ラルク 203', region: 'Sapporo', b24PropId: '358360', b24RoomId: '738965' },
  { code: 'LARC303', name_en: "L'Arc 303", name_ja: 'ラルク 303', region: 'Sapporo', b24PropId: '358360', b24RoomId: '740187' },
  { code: 'LAVENDER', name_en: 'Lavender', name_ja: 'ラベンダー', region: 'Sapporo', b24PropId: '358372', b24RoomId: '739001' },
  { code: 'LILAC', name_en: 'Lilac', name_ja: 'ライラック', region: 'Sapporo', b24PropId: '359025', b24RoomId: '740166' },
  { code: 'ODORI501', name_en: 'Odori 501', name_ja: '大通 501', region: 'Sapporo', b24PropId: '359057', b24RoomId: '740232' },
  { code: 'ODORI601', name_en: 'Odori 601', name_ja: '大通 601', region: 'Sapporo', b24PropId: '359058', b24RoomId: '740233' },
  { code: 'PIER6-101', name_en: 'PIER6 101', name_ja: 'ピア6 101', region: 'Otaru', b24PropId: '345378', b24RoomId: '713304' },
  { code: 'PIER6-103', name_en: 'PIER6 103', name_ja: 'ピア6 103', region: 'Otaru', b24PropId: '345378', b24RoomId: '713305' },
  { code: 'PIER6-202', name_en: 'PIER6 202', name_ja: 'ピア6 202', region: 'Otaru', b24PropId: '345378', b24RoomId: '713307' },
  { code: 'PIER6-203', name_en: 'PIER6 203', name_ja: 'ピア6 203', region: 'Otaru', b24PropId: '345378', b24RoomId: '713308' },
  { code: 'SHIRAKABA', name_en: 'Shirakaba', name_ja: 'シラカバ', region: 'Otaru', b24PropId: '349329', b24RoomId: '720817' },
  { code: 'TOKINOMA', name_en: 'Tokinoma', name_ja: 'トキノマ', region: 'Furano', b24PropId: '339017', b24RoomId: '700877' },
];

function parseMoney(v: string | undefined): number | null {
  if (!v) return null;
  const cleaned = v.replace(/[¥,\s]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function normalizeStage(val: string | undefined): string {
  const s = String(val || '').trim();
  if (!s) return 'N_Send';
  if (/^Y_Sent/i.test(s)) return 'Y_Sent';
  if (/^Y_Sched|^Queued/i.test(s)) return 'Queued';
  if (/^Y_Draft|^Draft/i.test(s)) return 'Draft';
  if (/^Y_Hold|^Hold/i.test(s)) return 'Hold';
  if (/^Y_Skip|^Skip/i.test(s)) return 'Skip';
  if (/^Y_Check|^Check/i.test(s)) return 'Check';
  if (/Failed|M_Reject|M_Broken/i.test(s)) return 'Failed';
  return 'N_Send';
}

function normalizeClean(val: string | undefined): 'N_Send' | 'Schd' | 'Skip' | 'Done' {
  const s = String(val || '').trim();
  if (s === 'Schd' || s === 'Skip' || s === 'Done') return s;
  return 'N_Send';
}

/**
 * Consolidates properties into the exact 14 approved short names (merging any duplicate
 * Beds24-synced rows seamlessly so zero messages or reservations are lost).
 */
export function consolidateCanonicalProperties(db: DatabaseSync): Map<string, number> {
  const now = new Date().toISOString();
  const byRoomKey = new Map<string, number>();

  for (const unit of CANONICAL_UNITS) {
    // Prefer existing canonical code row, else update matching beds24_room_id row
    let row = db.prepare('SELECT id FROM properties WHERE code = ?').get(unit.code) as
      | { id: number }
      | undefined;

    if (!row) {
      const ins = db
        .prepare(
          `INSERT INTO properties (code, name_en, name_ja, region, beds24_property_id, beds24_room_id, active, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(unit.code, unit.name_en, unit.name_ja, unit.region, unit.b24PropId, unit.b24RoomId, now);
      row = { id: Number(ins.lastInsertRowid) };
    } else {
      db.prepare(
        `UPDATE properties
         SET name_en = ?, name_ja = ?, region = ?, beds24_property_id = ?, beds24_room_id = ?, active = 1, updated_at = ?
         WHERE id = ?`
      ).run(unit.name_en, unit.name_ja, unit.region, unit.b24PropId, unit.b24RoomId, now, row.id);
    }

    // Reassign any duplicate property rows that shared the same beds24_room_id into this canonical row
    const dups = db
      .prepare(`SELECT id FROM properties WHERE beds24_room_id = ? AND id != ?`)
      .all(unit.b24RoomId, row.id) as Array<{ id: number }>;

    for (const dup of dups) {
      db.prepare('UPDATE reservations SET property_id = ? WHERE property_id = ?').run(row.id, dup.id);
      db.prepare('UPDATE kb_entries SET property_id = ? WHERE property_id = ?').run(row.id, dup.id);
      db.prepare('UPDATE jobs SET property_id = ? WHERE property_id = ?').run(row.id, dup.id);
      db.prepare('DELETE FROM user_properties WHERE property_id = ?').run(dup.id);
      db.prepare('DELETE FROM properties WHERE id = ?').run(dup.id);
    }

    byRoomKey.set(`${unit.b24PropId}:${unit.b24RoomId}`, row.id);
    if (!byRoomKey.has(`${unit.b24PropId}:`)) byRoomKey.set(`${unit.b24PropId}:`, row.id);
  }

  // Refresh Sapporo manager property links cleanly
  const sapporoMgr = db.prepare(`SELECT id FROM users WHERE email = 'sapporo@str.local'`).get() as
    | { id: number }
    | undefined;
  if (sapporoMgr) {
    db.prepare('DELETE FROM user_properties WHERE user_id = ?').run(sapporoMgr.id);
    const link = db.prepare('INSERT OR IGNORE INTO user_properties (user_id, property_id) VALUES (?, ?)');
    for (const p of db.prepare(`SELECT id FROM properties WHERE region = 'Sapporo'`).all() as Array<{ id: number }>) {
      link.run(sapporoMgr.id, p.id);
    }
  }

  return byRoomKey;
}

export function importLegacyCsvDirectory(db: DatabaseSync, importDir: string): {
  templatesImported: number;
  mVarUnitsUpdated: number;
  reservationsSynced: number;
  enquiriesSynced: number;
  archivedSynced: number;
  cancelledSynced: number;
  queuedDraftsSynced: number;
} {
  const byRoomKey = consolidateCanonicalProperties(db);
  const now = new Date().toISOString();

  // 1. Import M_Var into property variables_json (never logged)
  let mVarUnitsUpdated = 0;
  const mVarPath = path.join(importDir, 'M_Var.csv');
  if (fs.existsSync(mVarPath)) {
    const grid = parseCsv(fs.readFileSync(mVarPath, 'utf8'));
    if (grid.length >= 4) {
      const types: string[] = [];
      let carried = '';
      for (let c = 2; c < (grid[0]?.length || 0); c++) {
        if (grid[0][c]?.trim()) carried = grid[0][c].trim();
        types[c] = carried;
      }
      const keyRow = new Map<string, number>();
      for (let r = 2; r < grid.length; r++) {
        const k = (grid[r][0] || '').trim();
        if (k) keyRow.set(k, r);
      }
      const pIdRow = keyRow.get('beds24_property_id');
      const rIdRow = keyRow.get('beds24_room_id');
      if (pIdRow !== undefined && rIdRow !== undefined) {
        const propCols = new Map<string, number>();
        for (let c = 2; c < grid[0].length; c++) {
          if (types[c] === 'Property') {
            const pid = (grid[pIdRow][c] || '').trim();
            if (pid) propCols.set(pid, c);
          }
        }
        for (const unit of CANONICAL_UNITS) {
          const pCol = propCols.get(unit.b24PropId);
          let rCol: number | undefined;
          for (let c = 2; c < grid[0].length; c++) {
            if (
              types[c] === 'Room' &&
              (grid[pIdRow][c] || '').trim() === unit.b24PropId &&
              (grid[rIdRow][c] || '').trim() === unit.b24RoomId
            ) {
              rCol = c;
            }
          }
          const vars: Record<string, string> = {};
          for (const [key, rIdx] of keyRow.entries()) {
            const scope = (grid[rIdx][1] || '').trim();
            let val = '';
            if (scope === 'R' && rCol !== undefined) val = (grid[rIdx][rCol] || '').trim();
            else if (scope === 'P' && pCol !== undefined) val = (grid[rIdx][pCol] || '').trim();
            else {
              val =
                (rCol !== undefined ? (grid[rIdx][rCol] || '').trim() : '') ||
                (pCol !== undefined ? (grid[rIdx][pCol] || '').trim() : '');
            }
            if (val !== '') vars[key] = val;
          }
          const localId = byRoomKey.get(`${unit.b24PropId}:${unit.b24RoomId}`);
          if (localId && Object.keys(vars).length > 0) {
            db.prepare(
              `UPDATE properties
               SET variables_json = ?,
                   checkin_time = COALESCE(?, checkin_time),
                   checkout_time = COALESCE(?, checkout_time),
                   updated_at = ?
               WHERE id = ?`
            ).run(
              JSON.stringify(vars),
              vars.checkin_time || null,
              vars.checkout_time || null,
              now,
              localId
            );
            mVarUnitsUpdated++;
          }
        }
      }
    }
  }

  // 2. Import real M_Temp templates
  let templatesImported = 0;
  const mTempPath = path.join(importDir, 'M_Temp.csv');
  if (fs.existsSync(mTempPath)) {
    const rows = parseCsv(fs.readFileSync(mTempPath, 'utf8'));
    const hdr = rows[0] || [];
    const idx = (name: string) => hdr.indexOf(name);
    const kIdx = idx('Template Key');
    const lIdx = idx('Language');
    const tIdx = idx('Logic - Auto / Manual / Timing');
    const bIdx = idx('Body');

    const upsertTpl = db.prepare(
      `INSERT INTO templates (scope, property_id, template_key, language, timing_rule, body, version, updated_by, updated_at)
       VALUES ('global', NULL, ?, ?, ?, ?, 1, 'import@v1.3.4', ?)
       ON CONFLICT DO UPDATE SET timing_rule = excluded.timing_rule, body = excluded.body, updated_at = excluded.updated_at`
    );

    for (let r = 1; r < rows.length; r++) {
      const key = (rows[r][kIdx] || '').trim() as TemplateKey;
      const lang = (rows[r][lIdx] || '').trim() as MessageLang;
      const body = rows[r][bIdx] || '';
      if (!TEMPLATE_KEYS.includes(key) || !lang || !body.trim()) continue;
      upsertTpl.run(key, lang, (rows[r][tIdx] || 'Manual').trim(), body, now);
      templatesImported++;
    }
  }

  // 3. Import Res_Cur, Enq_Cur, Res_Archive, Res_Xxl with exact statuses & financials
  const importResTab = (filename: string, statusOverride: 'confirmed' | 'enquiry' | 'archived' | 'cancelled'): number => {
    const filePath = path.join(importDir, filename);
    if (!fs.existsSync(filePath)) return 0;
    const rows = parseCsv(fs.readFileSync(filePath, 'utf8'));
    if (rows.length < 2) return 0;
    const hdr = rows[0];
    const col = (name: string) => hdr.indexOf(name);

    const upsertRes = db.prepare(
      `INSERT INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
         guest_first, guest_last, guest_lang, lang_source, adults, children, infants, act_ttl,
         phone, email, country, subtotal, cleaning_fee, commission, payout, act_clean, mgmt_fee, margin,
         clean_status, manual_notes, received_at, retired_at, modified_at, synced_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(beds24_ref) DO UPDATE SET
         reservation_no = COALESCE(NULLIF(excluded.reservation_no, ''), reservations.reservation_no),
         property_id = excluded.property_id,
         status = excluded.status,
         ota = COALESCE(NULLIF(excluded.ota, ''), reservations.ota),
         checkin = excluded.checkin,
         checkout = excluded.checkout,
         nights = excluded.nights,
         guest_first = COALESCE(NULLIF(excluded.guest_first, ''), reservations.guest_first),
         guest_last = excluded.guest_last,
         guest_lang = excluded.guest_lang,
         lang_source = excluded.lang_source,
         adults = excluded.adults,
         children = excluded.children,
         infants = excluded.infants,
         act_ttl = COALESCE(excluded.act_ttl, reservations.act_ttl),
         phone = COALESCE(NULLIF(excluded.phone, ''), reservations.phone),
         email = COALESCE(NULLIF(excluded.email, ''), reservations.email),
         country = COALESCE(NULLIF(excluded.country, ''), reservations.country),
         subtotal = COALESCE(excluded.subtotal, reservations.subtotal),
         cleaning_fee = COALESCE(excluded.cleaning_fee, reservations.cleaning_fee),
         commission = COALESCE(excluded.commission, reservations.commission),
         payout = COALESCE(excluded.payout, reservations.payout),
         act_clean = COALESCE(excluded.act_clean, reservations.act_clean),
         mgmt_fee = COALESCE(excluded.mgmt_fee, reservations.mgmt_fee),
         margin = COALESCE(excluded.margin, reservations.margin),
         clean_status = excluded.clean_status,
         manual_notes = CASE WHEN excluded.manual_notes != '' THEN excluded.manual_notes ELSE reservations.manual_notes END,
         received_at = COALESCE(NULLIF(excluded.received_at, ''), reservations.received_at),
         retired_at = excluded.retired_at,
         synced_at = excluded.synced_at`
    );

    const upsertStage = db.prepare(
      `INSERT INTO reservation_stages (reservation_id, stage_key, state, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 'import@v1.3.4')
       ON CONFLICT(reservation_id, stage_key) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`
    );

    let count = 0;
    db.exec('BEGIN');
    try {
      for (let r = 1; r < rows.length; r++) {
        const line = rows[r];
        const get = (name: string) => {
          const i = col(name);
          return i >= 0 ? (line[i] || '').trim() : '';
        };
        const b24Ref = get('B24 Ref No.');
        const propIdStr = get('Property ID');
        const roomIdStr = get('Room ID');
        const localPropId = byRoomKey.get(`${propIdStr}:${roomIdStr}`) ?? byRoomKey.get(`${propIdStr}:`);
        if (!b24Ref || !localPropId) continue;

        const checkin = get('Checkin').slice(0, 10);
        const checkout = get('Checkout').slice(0, 10);
        if (!checkin || !checkout) continue;

        const nights = Number(get('Nights')) || Math.max(1, Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86400_000));
        const a = Number(get('A')) || 0;
        const c = Number(get('C')) || 0;
        const inf = Number(get('I')) || 0;
        const ttl = Number(get('TTL')) || Math.max(1, a + c + inf);
        const actTtlRaw = Number(get('Act_TTL'));
        const actTtl = Number.isFinite(actTtlRaw) && actTtlRaw > 0 ? actTtlRaw : ttl;

        const langSourceRaw = get('Lang Source') || 'default';
        const resolvedLang = resolveGuestLanguage({
          langSource: langSourceRaw === 'manual' ? 'manual' : undefined,
          currentLang: get('G_Lang') || 'en',
          otaLanguage: get('G_Lang'),
          country: get('Country'),
          phone: get('Phone'),
        });

        const firstName = get('First Name') || get('Guest First') || 'Guest';
        const lastName = get('Last Name') || get('Guest Last') || '';
        const retiredAt = get('Retired At') || null;
        const effectiveStatus = statusOverride === 'enquiry' && retiredAt ? 'archived' : statusOverride;

        upsertRes.run(
          b24Ref,
          get('Reservation No.') || b24Ref,
          localPropId,
          effectiveStatus,
          get('OTA') || 'DIR',
          checkin,
          checkout,
          nights,
          firstName,
          lastName,
          (get('G_Lang') as MessageLang) || resolvedLang.lang,
          langSourceRaw,
          a || ttl,
          c,
          inf,
          actTtl,
          get('Phone') || null,
          get('Email') || null,
          get('Country') || null,
          parseMoney(get('Subtotal')),
          parseMoney(get('Cleaning')),
          parseMoney(get('Comm')),
          parseMoney(get('Payout')),
          parseMoney(get('Act_Clean')),
          parseMoney(get('Mgmt_Fee')),
          parseMoney(get('G_Margin')),
          normalizeClean(get('Clean')),
          get('Manual Notes'),
          get('Res_Dt') || null,
          retiredAt,
          get('Modified Date') || now,
          now
        );

        const localRes = db.prepare('SELECT id FROM reservations WHERE beds24_ref = ?').get(b24Ref) as { id: number };
        for (const sk of STAGE_KEYS) {
          upsertStage.run(localRes.id, sk, normalizeStage(get(sk)), now);
        }
        count++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return count;
  };

  const archivedSynced = importResTab('Res_Archive.csv', 'archived');
  const cancelledSynced = importResTab('Res_Xxl.csv', 'cancelled');
  const enquiriesSynced = importResTab('Enq_Cur.csv', 'enquiry');
  const reservationsSynced = importResTab('Res_Cur.csv', 'confirmed');

  // 4. Import M_Q scheduled_at + staged draft bodies
  let queuedDraftsSynced = 0;
  const mqPath = path.join(importDir, 'M_Q.csv');
  if (fs.existsSync(mqPath)) {
    const rows = parseCsv(fs.readFileSync(mqPath, 'utf8'));
    const hdr = rows[0] || [];
    const col = (name: string) => hdr.indexOf(name);
    const updSched = db.prepare(
      `UPDATE reservation_stages SET scheduled_at = ? WHERE reservation_id = ? AND stage_key = ?`
    );
    const insDraft = db.prepare(
      `INSERT INTO drafts (reservation_id, template_key, origin, language, body, body_ja, state, updated_by, updated_at)
       VALUES (?, ?, 'template', ?, ?, ?, 'draft', 'import@v1.3.4', ?)`
    );

    db.exec('BEGIN');
    try {
      for (let r = 1; r < rows.length; r++) {
        const line = rows[r];
        const get = (name: string) => {
          const i = col(name);
          return i >= 0 ? (line[i] || '').trim() : '';
        };
        const b24Ref = get('B24 Ref No.');
        const key = get('Template Key');
        const state = get('State').toLowerCase();
        if (!b24Ref || !['draft', 'queued', 'approved', 'hold', 'check', 'failed'].includes(state)) continue;

        const localRes = db.prepare('SELECT id FROM reservations WHERE beds24_ref = ?').get(b24Ref) as
          | { id: number }
          | undefined;
        if (!localRes) continue;

        const stageKey: StageKey | null =
          key === 'Review_ABB' || key === 'Review_BKG'
            ? 'Review'
            : STAGE_KEYS.includes(key as StageKey)
              ? (key as StageKey)
              : null;

        if (stageKey && get('Scheduled At')) {
          updSched.run(get('Scheduled At'), localRes.id, stageKey);
        }

        const body = get('Body');
        if (body && key) {
          const existing = db
            .prepare(`SELECT id FROM drafts WHERE reservation_id = ? AND template_key = ? AND state = 'draft'`)
            .get(localRes.id, key) as { id: number } | undefined;
          if (!existing) {
            insDraft.run(localRes.id, key, get('Language') || 'en', body, get('Body JA') || null, now);
            queuedDraftsSynced++;
          }
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return {
    templatesImported,
    mVarUnitsUpdated,
    reservationsSynced,
    enquiriesSynced,
    archivedSynced,
    cancelledSynced,
    queuedDraftsSynced,
  };
}

if (require.main === module) {
  const dir = path.join(process.cwd(), 'data', 'import');
  const result = importLegacyCsvDirectory(getDb(), dir);
  console.log('Legacy CSV import summary:', result);
}
