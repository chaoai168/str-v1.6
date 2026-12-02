import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../src/lib/db';
import { refreshAllPipelineHealth } from '../src/lib/services/health';
import { parseCsv } from '../src/lib/services/import-legacy';

const db = getDb();
const importDir = path.join(process.cwd(), 'data', 'import');

function num(v: string | undefined | null): number | null {
  if (!v) return null;
  const cleaned = String(v).replace(/[¥,\s%]/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === 'N/A') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

// Canonical unit-code normalizer (maps PE sheet names -> properties.id)
const propRows = db.prepare('SELECT id, code, name_en, region, beds24_property_id, beds24_room_id FROM properties WHERE active = 1').all() as Array<{
  id: number;
  code: string;
  name_en: string;
  region: string;
  beds24_property_id: string | null;
  beds24_room_id: string | null;
}>;

const normKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const propByNorm = new Map<string, (typeof propRows)[number]>();
const propByB24 = new Map<string, (typeof propRows)[number]>();

for (const p of propRows) {
  propByNorm.set(normKey(p.name_en), p);
  propByNorm.set(normKey(p.code), p);
  if (p.beds24_property_id && p.beds24_room_id) {
    propByB24.set(`${p.beds24_property_id}:${p.beds24_room_id}`, p);
  }
}

function findProp(label: string, b24PropId?: string, b24RoomId?: string) {
  if (b24PropId && b24RoomId) {
    const exact = propByB24.get(`${b24PropId.trim()}:${b24RoomId.trim()}`);
    if (exact) return exact;
  }
  const n = normKey(label || '');
  if (propByNorm.has(n)) return propByNorm.get(n)!;
  // Common aliases
  for (const [k, v] of propByNorm.entries()) {
    if (n && (k.includes(n) || n.includes(k))) return v;
  }
  return null;
}

function readCsvRecords(file: string): Array<Record<string, string>> {
  const full = path.join(importDir, file);
  if (!fs.existsSync(full)) return [];
  const rows = parseCsv(fs.readFileSync(full, 'utf8'));
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = (r[i] || '').trim();
    });
    return obj;
  });
}

console.log('1. Importing D_Prices -> property_economics...');
const dPrices = readCsvRecords('PE_D_Prices.csv');
let econCount = 0;
db.exec('BEGIN');
for (const row of dPrices) {
  const p = findProp(row['Unit']);
  if (!p) continue;
  const floor40 = Math.round(num(row['Night price floor — 40% margin']) || 5000);
  const floor50 = Math.round(num(row['Night price floor — 50% margin']) || 6500);
  const ceiling = Math.round(num(row['Soft review ceiling']) || 80000);
  db.prepare(
    `INSERT INTO property_economics (
       property_id, profile, capacity, base_guests, base_rate_b24, proposed_base_rate,
       extra_guest_fee, abb_clean_fee, bkg_clean_fee, clean_cost, clean_cost_note,
       mgmt_fee_pct, mgmt_fee_note, utilities_per_night, abb_fee_pct, bkg_fee_pct,
       floor_40, floor_50, soft_ceiling, period_sensitivity, updated_by, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed-v13', datetime('now'))
     ON CONFLICT(property_id) DO UPDATE SET
       profile = excluded.profile,
       capacity = excluded.capacity,
       base_guests = excluded.base_guests,
       base_rate_b24 = excluded.base_rate_b24,
       proposed_base_rate = excluded.proposed_base_rate,
       extra_guest_fee = excluded.extra_guest_fee,
       abb_clean_fee = excluded.abb_clean_fee,
       bkg_clean_fee = excluded.bkg_clean_fee,
       clean_cost = excluded.clean_cost,
       clean_cost_note = excluded.clean_cost_note,
       mgmt_fee_pct = excluded.mgmt_fee_pct,
       mgmt_fee_note = excluded.mgmt_fee_note,
       utilities_per_night = excluded.utilities_per_night,
       abb_fee_pct = excluded.abb_fee_pct,
       bkg_fee_pct = excluded.bkg_fee_pct,
       floor_40 = excluded.floor_40,
       floor_50 = excluded.floor_50,
       soft_ceiling = excluded.soft_ceiling,
       period_sensitivity = excluded.period_sensitivity,
       updated_at = datetime('now')`
  ).run(
    p.id,
    row['Profile'] || 'Room',
    Math.round(num(row['Capacity P_Detail']) || 4),
    Math.round(num(row['Base guests']) || 2),
    Math.round(num(row['Current base B24']) || 15000),
    Math.round(num(row['Proposed base B24']) || 15000),
    Math.round(num(row['Current extra guest']) || 0),
    Math.round(num(row['Current ABB clean fee']) || 0),
    Math.round(num(row['Current BKG clean fee']) || 0),
    Math.round(num(row['Clean cost assumption']) || 0),
    row['Clean cost status'] || null,
    num(row['Manager % assumption']) ?? 0,
    row['Manager status'] || null,
    Math.round(num(row['Utilities/ night assumption']) || 0),
    num(row['ABB fee assumption']) ?? 15.5,
    num(row['BKG all-in fee assumption']) ?? 14.3,
    floor40,
    floor50,
    ceiling,
    num(row['Period sensitivity']) ?? 1.0
  );
  econCount++;
}
db.exec('COMMIT');

console.log('2. Importing Competitors -> competitors...');
const compRows = readCsvRecords('PE_Competitors.csv');
const slotCounters = new Map<number, number>();
let compCount = 0;
db.exec('BEGIN');
for (const row of compRows) {
  const p = findProp(row['My property']);
  const name = row['Competitor property name'];
  if (!p || !name) continue;
  const slot = (slotCounters.get(p.id) || 0) + 1;
  slotCounters.set(p.id, slot);
  db.prepare(
    `INSERT INTO competitors (property_id, slot, name, airbnb_url, booking_url, rationale, active)
     VALUES (?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(property_id, slot) DO UPDATE SET
       name = excluded.name, airbnb_url = excluded.airbnb_url,
       booking_url = excluded.booking_url, rationale = excluded.rationale`
  ).run(p.id, slot, name, row['Competitor Airbnb URL'] || null, row['Competitor Booking.com URL'] || null, row['Reason for choosing'] || null);
  compCount++;
}
db.exec('COMMIT');

console.log('3. Importing B24_Prices + Reco + Price_Review -> daily_rates...');
const b24Rows = readCsvRecords('PE_B24_Prices.csv');
const recoRows = readCsvRecords('PE_Reco.csv');
const reviewRows = readCsvRecords('Price_Review.csv');

db.exec('BEGIN');
let rateCount = 0;
for (const r of b24Rows) {
  const p = findProp(r['Unit']);
  const date = r['Date'];
  if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
  db.prepare(
    `INSERT INTO daily_rates (property_id, stay_date, b24_price, rooms_avail, b24_fetched_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(property_id, stay_date) DO UPDATE SET
       b24_price = excluded.b24_price,
       rooms_avail = excluded.rooms_avail,
       b24_fetched_at = excluded.b24_fetched_at`
  ).run(p.id, date, num(r['Beds24 price ¥']), num(r['Rooms available']), r['Fetched at'] || null);
  rateCount++;
}

for (const r of recoRows) {
  const p = findProp(r['Unit']);
  const date = r['Date'];
  if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
  const expl = r['Explanation'] || Object.values(r).slice(-1)[0] || '';
  db.prepare(
    `INSERT INTO daily_rates (
       property_id, stay_date, period_name, comp_median, b24_price, base_x_index, auto_price, explanation
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(property_id, stay_date) DO UPDATE SET
       period_name = excluded.period_name,
       comp_median = COALESCE(excluded.comp_median, daily_rates.comp_median),
       b24_price = COALESCE(daily_rates.b24_price, excluded.b24_price),
       base_x_index = excluded.base_x_index,
       auto_price = excluded.auto_price,
       explanation = excluded.explanation`
  ).run(
    p.id,
    date,
    r['Current period'] || null,
    num(r['Matched-sample comp median ¥']),
    num(r['Beds24 now ¥']),
    num(r['Calendar Base x Index ¥']),
    num(r['Recommended ¥']),
    expl || null
  );
}

let aiReviewMerged = 0;
for (const r of reviewRows) {
  const p = findProp(r['Unit']);
  const date = r['Date'];
  if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
  const statusRaw = (r['Status'] || '').toLowerCase();
  const mappedStatus =
    statusRaw === 'posted' || statusRaw === 'applied'
      ? 'posted'
      : statusRaw === 'kept'
        ? 'kept'
        : statusRaw === 'check'
          ? 'check'
          : 'pending';
  db.prepare(
    `INSERT INTO daily_rates (property_id, stay_date, ai_price, ai_source, ai_comment, decision_status)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(property_id, stay_date) DO UPDATE SET
       ai_price = excluded.ai_price,
       ai_source = excluded.ai_source,
       ai_comment = excluded.ai_comment,
       decision_status = CASE WHEN daily_rates.decision_status = 'pending' THEN excluded.decision_status ELSE daily_rates.decision_status END`
  ).run(p.id, date, num(r['Price']), r['Source'] || 'AI-Suggest', r['Comments'] || null, mappedStatus);
  aiReviewMerged++;
}
db.exec('COMMIT');

console.log('4. Importing Comp_Rates -> comp_quotes...');
const quoteRows = readCsvRecords('PE_Comp_Rates.csv');
let quoteCount = 0;
db.exec('BEGIN');
for (const r of quoteRows) {
  const p = findProp(r['Unit']);
  const date = r['Date'];
  const slot = Math.round(num(r['Slot']) || 0);
  if (!p || !slot || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
  db.prepare(
    `INSERT INTO comp_quotes (property_id, slot, stay_date, night_rate, cleaning_fee, stay_total, method, checked_at, min_nights)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(property_id, slot, stay_date) DO UPDATE SET
       night_rate = excluded.night_rate,
       cleaning_fee = excluded.cleaning_fee,
       stay_total = excluded.stay_total,
       method = excluded.method,
       checked_at = excluded.checked_at`
  ).run(
    p.id,
    slot,
    date,
    num(r['Night rate']),
    num(r['Cleaning fee']),
    num(r['Stay total']),
    r['Method'] || null,
    r['Checked at'] || null,
    num(r['Min nights'])
  );
  quoteCount++;
}
// Propagate latest comp checked_at onto daily_rates
db.exec(`
  UPDATE daily_rates
  SET comp_checked_at = (
    SELECT MAX(checked_at) FROM comp_quotes q WHERE q.property_id = daily_rates.property_id
  )
  WHERE comp_checked_at IS NULL
`);
db.exec('COMMIT');

console.log('5. Importing Rev1.json -> reviews & Rev2.json -> review_actions...');
let reviewCount = 0;
const rev1Path = path.join(importDir, 'Rev1.json');
if (fs.existsSync(rev1Path)) {
  const rows = JSON.parse(fs.readFileSync(rev1Path, 'utf8')) as string[][];
  const headers = (rows[0] || []).map((h) => h.trim());
  const idx = (name: string) => headers.indexOf(name);
  db.exec('BEGIN');
  for (const r of rows.slice(1)) {
    const ota = (r[idx('OTA')] || 'ABB').trim();
    const p = findProp(`${r[idx('Property')] || ''} ${r[idx('Room')] || ''}`, r[idx('Beds24 Property ID')], r[idx('Beds24 Room ID')])
      || findProp(r[idx('Room')] || r[idx('Property')] || '');
    const extId = (r[idx('Review ID')] || '').trim();
    if (!p || !extId) continue;
    const hostReply = (r[idx('Host Reply')] || '').trim();
    const replyStatus = hostReply ? 'replied' : 'needs_reply';
    const revDate = (r[idx('Review Date (source)')] || '').slice(0, 10) || '2026-01-01';
    db.prepare(
      `INSERT INTO reviews (
         property_id, ota, external_review_id, reservation_no, beds24_ref, review_date,
         language, reviewer_name, reviewer_country, overall_score, score_scale,
         comments, positive_text, negative_text, cleanliness, location, value_score, accuracy,
         checkin_score, communication_score, comfort_score, facilities_score, staff_score,
         host_reply, reply_date, reply_status, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(external_review_id) DO UPDATE SET
         overall_score = excluded.overall_score,
         comments = excluded.comments,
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
         reply_status = CASE WHEN reviews.reply_status = 'replied' THEN 'replied' ELSE excluded.reply_status END`
    ).run(
      p.id,
      ota,
      extId,
      r[idx('OTA Reservation ID')] || null,
      r[idx('B24 Reservation ID')] || null,
      revDate,
      r[idx('Language')] || null,
      r[idx('Reviewer Name')] || null,
      r[idx('Reviewer Country')] || null,
      num(r[idx('Overall Score')]),
      num(r[idx('Score Scale')]) || (ota === 'BKG' ? 10 : 5),
      r[idx('Comments')] || r[idx('BKG Headline')] || null,
      r[idx('BKG Positive')] || null,
      r[idx('BKG Negative')] || null,
      num(r[idx('Cleanliness')]),
      num(r[idx('Location')]),
      num(r[idx('Value')]),
      num(r[idx('ABB Accuracy')]),
      num(r[idx('ABB Check-in')] || r[idx('Check-in')]),
      num(r[idx('ABB Communication')] || r[idx('Communication')]),
      num(r[idx('BKG Comfort')] || r[idx('Comfort')]),
      num(r[idx('BKG Facilities')] || r[idx('Facilities')]),
      num(r[idx('BKG Staff')] || r[idx('Staff')]),
      hostReply || null,
      (r[idx('Reply Date (source)')] || '').slice(0, 10) || null,
      replyStatus
    );
    reviewCount++;
  }
  db.exec('COMMIT');
}

let actionCount = 0;
const existingActions = (db.prepare('SELECT COUNT(*) AS c FROM review_actions').get() as { c: number }).c;
const rev2Path = path.join(importDir, 'Rev2.json');
if (existingActions === 0 && fs.existsSync(rev2Path)) {
  const rows = JSON.parse(fs.readFileSync(rev2Path, 'utf8')) as string[][];
  const headers = (rows[0] || []).map((h) => h.trim());
  const idx = (name: string) => headers.indexOf(name);
  db.exec('BEGIN');
  for (const r of rows.slice(1)) {
    const listing = (r[idx('Listing')] || '').trim();
    if (!listing) continue;
    const [unitRaw, otaRaw] = listing.split('—').map((x) => x.trim());
    const p = findProp(unitRaw);
    if (!p) continue;
    const recs = (r[idx('AI Recommendations')] || '')
      .split('\n')
      .map((l) => l.replace(/^[•\-*]\s*/, '').trim())
      .filter((l) => l.length > 4);
    for (const rec of recs.slice(0, 4)) {
      const cat = /clean|dish|towel|dust/i.test(rec)
        ? 'Cleaning'
        : /guide|mention|share|clarify|listing|price/i.test(rec)
          ? 'Guide'
          : /pot|seasoning|kitchen|heater|heating/i.test(rec)
            ? 'Amenities'
            : 'Maintenance';
      db.prepare(
        `INSERT INTO review_actions (property_id, ota, category, title, detail, assignee, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', datetime('now'), datetime('now'))`
      ).run(p.id, otaRaw || 'ABB', cat, rec, `Extracted from ${listing} guest review synthesis.`, p.region === 'Sapporo' ? 'Sapporo Manager' : 'Owner');
      actionCount++;
    }
  }
  db.exec('COMMIT');
}

console.log('6. Seeding editable Hokkaido Prefecture + Municipal Accommodation Tax rules...');
const existingTax = (db.prepare('SELECT COUNT(*) AS c FROM tax_rules').get() as { c: number }).c;
if (existingTax === 0) {
  const defaultRules = [
    ['Hokkaido Prefecture', 'ALL', 'Under ¥20,000 / person / night', 0, 19999, 100, '2026-04-01', 'Hokkaido Prefectural Accommodation Tax (Apr 2026 tier 1)'],
    ['Hokkaido Prefecture', 'ALL', '¥20,000 – ¥49,999 / person / night', 20000, 49999, 200, '2026-04-01', 'Hokkaido Prefectural Accommodation Tax (Apr 2026 tier 2)'],
    ['Hokkaido Prefecture', 'ALL', '¥50,000+ / person / night', 50000, null, 500, '2026-04-01', 'Hokkaido Prefectural Accommodation Tax (Apr 2026 tier 3)'],
    ['Sapporo City', 'Sapporo', 'Under ¥50,000 / person / night', 0, 49999, 200, '2026-04-01', 'Sapporo Municipal Accommodation Tax (tier 1)'],
    ['Sapporo City', 'Sapporo', '¥50,000+ / person / night', 50000, null, 500, '2026-04-01', 'Sapporo Municipal Accommodation Tax (tier 2)'],
    ['Otaru City', 'Otaru', 'Flat rate / person / night', 0, null, 200, '2026-04-01', 'Otaru Municipal Accommodation Tax (editable if ordinance updates)'],
    ['Furano City', 'Furano', 'Under ¥20,000 / person / night', 0, 19999, 200, '2026-04-01', 'Furano Municipal Accommodation Tax (editable tier 1)'],
    ['Furano City', 'Furano', '¥20,000 – ¥49,999 / person / night', 20000, 49999, 300, '2026-04-01', 'Furano Municipal Accommodation Tax (editable tier 2)'],
    ['Furano City', 'Furano', '¥50,000+ / person / night', 50000, null, 500, '2026-04-01', 'Furano Municipal Accommodation Tax (editable tier 3)'],
  ] as const;

  db.exec('BEGIN');
  for (const r of defaultRules) {
    db.prepare(
      `INSERT INTO tax_rules (jurisdiction, scope_region, tier_label, min_nightly_jpy, max_nightly_jpy, tax_per_person_night, effective_from, active, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(...r);
  }
  db.exec('COMMIT');
}

console.log('7. Refreshing live pipeline health & integrity checks...');
const health = refreshAllPipelineHealth(db);

console.log({
  econCount,
  compCount,
  rateCount,
  aiReviewMerged,
  quoteCount,
  reviewCount,
  actionCount,
  healthStatus: health.overallStatus,
  healthErrors: health.errorCount,
  healthWarnings: health.warningCount,
});
