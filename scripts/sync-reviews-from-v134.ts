/**
 * Syncs complete review data (all 9 sub-scores, exact Odori 501/601 room split, and
 * active Rev_Overview Positives/Negatives/AI Recommendations/Actions) from STR V1.3.4 Google Sheet.
 *
 * Usage:
 *   npx tsx scripts/sync-reviews-from-v134.ts
 */

import { execFileSync } from 'node:child_process';
import { getDb } from '../src/lib/db';

const SHEET_ID = process.env.STR_V134_SHEET_ID || '1S2TSdJUQqTqfVyT8phdG4QjvAtJgTGe6d2J65TC_gkc';

const GROUP_KEY_TO_PRIMARY_CODE: Record<string, string> = {
  '339017': 'TOKINOMA',
  '349329': 'SHIRAKABA',
  '345378': 'PIER6-101',
  '358372': 'LAVENDER',
  '359025': 'LILAC',
  '358360': 'LARC201',
  odori: 'ODORI501',
};

function readSheetRange(range: string): string[][] {
  const out = execFileSync('gsheets', ['readonly', 'read', '--json', SHEET_ID, range], {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  return JSON.parse(out) as string[][];
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function main() {
  const db = getDb();
  const props = db
    .prepare('SELECT id, code, name_en, region, beds24_property_id, beds24_room_id FROM properties WHERE active = 1')
    .all() as Array<{
    id: number;
    code: string;
    name_en: string;
    region: string;
    beds24_property_id: string | null;
    beds24_room_id: string | null;
  }>;

  const byRoomId = new Map<string, (typeof props)[number]>();
  const byPropId = new Map<string, (typeof props)[number][]>();
  const byCode = new Map<string, (typeof props)[number]>();
  for (const p of props) {
    byCode.set(p.code, p);
    if (p.beds24_room_id) byRoomId.set(String(p.beds24_room_id).trim(), p);
    if (p.beds24_property_id) {
      const k = String(p.beds24_property_id).trim();
      if (!byPropId.has(k)) byPropId.set(k, []);
      byPropId.get(k)!.push(p);
    }
  }

  function resolveProp(propName: string, roomName: string, b24PropId: string, b24RoomId: string) {
    const rid = String(b24RoomId || '').trim();
    if (rid && byRoomId.has(rid)) return byRoomId.get(rid)!;

    const combined = `${propName} ${roomName}`.toLowerCase();
    // Explicit room-level disambiguation for Odori 501 vs 601, PIER6, and L'Arc
    if (combined.includes('odori') || combined.includes('501') || combined.includes('601')) {
      if (combined.includes('601')) return byCode.get('ODORI601') || null;
      if (combined.includes('501')) return byCode.get('ODORI501') || null;
    }
    if (combined.includes('pier6') || combined.includes('pier 6')) {
      for (const suffix of ['101', '103', '202', '203']) {
        if (combined.includes(suffix)) return byCode.get(`PIER6-${suffix}`) || null;
      }
      return byCode.get('PIER6-101') || null;
    }
    if (combined.includes('arc') || combined.includes('larc')) {
      for (const suffix of ['201', '202', '203', '303']) {
        if (combined.includes(suffix)) return byCode.get(`LARC${suffix}`) || null;
      }
      return byCode.get('LARC201') || null;
    }

    const pid = String(b24PropId || '').trim();
    if (pid && byPropId.has(pid)) return byPropId.get(pid)![0];

    for (const p of props) {
      if (combined.includes(p.code.toLowerCase()) || combined.includes(p.name_en.toLowerCase())) {
        return p;
      }
    }
    return null;
  }

  console.log('1. Reading Rev1 from STR V1.3.4...');
  const rev1 = readSheetRange('Rev1!A1:AZ1000');
  const h1 = (rev1[0] || []).map((x) => x.trim());
  const i1 = (name: string) => h1.indexOf(name);

  let upsertedReviews = 0;
  const upsertRev = db.prepare(
    `INSERT INTO reviews (
       property_id, ota, external_review_id, reservation_no, beds24_ref, review_date,
       language, reviewer_name, reviewer_country, overall_score, score_scale,
       comments, positive_text, negative_text,
       cleanliness, location, value_score, accuracy,
       checkin_score, communication_score, comfort_score, facilities_score, staff_score,
       host_reply, reply_date, reply_status, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(external_review_id) DO UPDATE SET
       property_id = excluded.property_id,
       reservation_no = COALESCE(NULLIF(excluded.reservation_no, ''), reviews.reservation_no),
       beds24_ref = COALESCE(NULLIF(excluded.beds24_ref, ''), reviews.beds24_ref),
       overall_score = COALESCE(excluded.overall_score, reviews.overall_score),
       comments = COALESCE(excluded.comments, reviews.comments),
       positive_text = COALESCE(excluded.positive_text, reviews.positive_text),
       negative_text = COALESCE(excluded.negative_text, reviews.negative_text),
       cleanliness = COALESCE(excluded.cleanliness, reviews.cleanliness),
       location = COALESCE(excluded.location, reviews.location),
       value_score = COALESCE(excluded.value_score, reviews.value_score),
       accuracy = COALESCE(excluded.accuracy, reviews.accuracy),
       checkin_score = COALESCE(excluded.checkin_score, reviews.checkin_score),
       communication_score = COALESCE(excluded.communication_score, reviews.communication_score),
       comfort_score = COALESCE(excluded.comfort_score, reviews.comfort_score),
       facilities_score = COALESCE(excluded.facilities_score, reviews.facilities_score),
       staff_score = COALESCE(excluded.staff_score, reviews.staff_score),
       host_reply = COALESCE(NULLIF(reviews.host_reply, ''), excluded.host_reply),
       reply_date = COALESCE(reviews.reply_date, excluded.reply_date),
       reply_status = CASE WHEN reviews.reply_status = 'replied' THEN 'replied' ELSE excluded.reply_status END,
       updated_at = datetime('now')`
  );

  db.exec('BEGIN');
  try {
    for (const r of rev1.slice(1)) {
      const extId = (r[i1('Review ID')] || '').trim();
      if (!extId) continue;
      const ota = (r[i1('OTA')] || 'ABB').trim();
      const prop = resolveProp(
        r[i1('Property')] || '',
        r[i1('Room')] || '',
        r[i1('Beds24 Property ID')] || '',
        r[i1('Beds24 Room ID')] || ''
      );
      if (!prop) continue;

      let cleanliness = num(r[i1('Cleanliness')]);
      let location = num(r[i1('Location')]);
      let value = num(r[i1('Value')]);
      let accuracy = num(r[i1('ABB Accuracy')]);
      let checkin = num(r[i1('ABB Check-in')]);
      let communication = num(r[i1('ABB Communication')]);
      const comfort = num(r[i1('BKG Comfort')]);
      const facilities = num(r[i1('BKG Facilities')]);
      const staff = num(r[i1('BKG Staff')]);

      // Fallback: parse ABB Category Ratings JSON if any ABB sub-score cell is empty
      const catJson = r[i1('ABB Category Ratings JSON')];
      if (catJson && catJson.startsWith('[')) {
        try {
          const arr = JSON.parse(catJson) as Array<{ category?: string; rating?: number }>;
          for (const item of arr) {
            const cat = (item.category || '').toLowerCase();
            const val = num(item.rating);
            if (!val) continue;
            if (cat === 'cleanliness' && !cleanliness) cleanliness = val;
            if (cat === 'location' && !location) location = val;
            if (cat === 'value' && !value) value = val;
            if (cat === 'accuracy' && !accuracy) accuracy = val;
            if ((cat === 'checkin' || cat === 'check_in') && !checkin) checkin = val;
            if (cat === 'communication' && !communication) communication = val;
          }
        } catch {
          // ignore malformed JSON
        }
      }

      const hostReply = (r[i1('Host Reply')] || '').trim();
      const replyStatus = hostReply ? 'replied' : 'needs_reply';
      const revDate = (r[i1('Review Date (source)')] || '').slice(0, 10) || '2026-01-01';

      upsertRev.run(
        prop.id,
        ota,
        extId,
        r[i1('OTA Reservation ID')] || null,
        r[i1('B24 Reservation ID')] || null,
        revDate,
        r[i1('Language')] || r[i1('Review Detected Language')] || null,
        r[i1('Reviewer Name')] || null,
        r[i1('Reviewer Country')] || null,
        num(r[i1('Overall Score')]),
        num(r[i1('Score Scale')]) || (ota === 'BKG' ? 10 : 5),
        r[i1('Comments')] || r[i1('BKG Headline')] || null,
        r[i1('BKG Positive')] || null,
        r[i1('BKG Negative')] || null,
        cleanliness,
        location,
        value,
        accuracy,
        checkin,
        communication,
        comfort,
        facilities,
        staff,
        hostReply || null,
        (r[i1('Reply Date (source)')] || '').slice(0, 10) || null,
        replyStatus
      );
      upsertedReviews++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  console.log(`   Upserted ${upsertedReviews} reviews.`);

  console.log('2. Reading Rev_Overview from STR V1.3.4...');
  const ov = readSheetRange('Rev_Overview!A1:N1000');
  const h2 = (ov[0] || []).map((x) => x.trim());
  const i2 = (name: string) => h2.indexOf(name);

  let importedOverview = 0;
  db.exec('BEGIN');
  try {
    // Replace old seed synthesis rows with exact active STR V1.3.4 Rev_Overview rows
    db.prepare(
      `DELETE FROM review_actions
       WHERE detail LIKE 'Extracted from%' OR detail LIKE 'STR V1.3.4 Rev_Overview%'`
    ).run();

    const ins = db.prepare(
      `INSERT INTO review_actions (property_id, ota, category, title, detail, assignee, status, created_at, updated_at)
       VALUES (?, 'ALL', ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
    );

    const seen = new Set<string>();
    for (const r of ov.slice(1)) {
      const statusRaw = (r[i2('Status')] || '').trim().toLowerCase();
      if (statusRaw !== 'active' && statusRaw !== 'completed' && statusRaw !== 'done') continue;
      const secRaw = (r[i2('Section')] || '').trim().toLowerCase();
      if (secRaw === 'ai_state' || secRaw === 'ai_output' || secRaw === 'actioned_reviews' || secRaw === 'actioned') {
        continue;
      }

      const gk = (r[i2('Group Key')] || '').trim().toLowerCase();
      const primaryCode = GROUP_KEY_TO_PRIMARY_CODE[gk];
      const prop = primaryCode ? byCode.get(primaryCode) : null;
      const text = (r[i2('Text')] || '').trim();
      if (!prop || !text) continue;

      let category = 'Maintenance';
      let mappedStatus: 'open' | 'done' = statusRaw === 'completed' || statusRaw === 'done' ? 'done' : 'open';

      if (secRaw === 'positive' || secRaw === 'positives') {
        category = 'positive';
      } else if (secRaw === 'negative' || secRaw === 'negatives') {
        category = 'negative';
      } else if (secRaw === 'recommendations' || secRaw === 'ai_recommendations' || secRaw === 'recommendation') {
        category = 'ai_rec';
      } else if (secRaw === 'actions' || secRaw === 'action') {
        category = 'Maintenance';
      } else if (secRaw === 'action_completed' || secRaw === 'completed') {
        category = 'Maintenance';
        mappedStatus = 'done';
      } else {
        continue;
      }

      const dedupKey = `${prop.id}|${category}|${text.toLowerCase()}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const assignee = prop.region === 'Sapporo' ? 'Sapporo Manager' : 'Owner';
      ins.run(prop.id, category, text, `STR V1.3.4 Rev_Overview (${secRaw})`, assignee, mappedStatus);
      importedOverview++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  console.log(`   Imported ${importedOverview} active Rev_Overview points.`);
}

main();
