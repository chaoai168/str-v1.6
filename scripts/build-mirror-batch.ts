import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../src/lib/db';
import { parseCsv } from '../src/lib/services/import-legacy';

const db = getDb();
const importDir = path.join(process.cwd(), 'data', 'import');
const outFile = path.join(process.cwd(), 'data', 'exports', 'mirror-batch.json');

function toRows(records: Array<Record<string, unknown>>): string[][] {
  if (!records.length) return [];
  const headers = Object.keys(records[0]);
  return [
    headers,
    ...records.map((r) => headers.map((h) => (r[h] === null || r[h] === undefined ? '' : String(r[h])))),
  ];
}

function readCsvTab(filename: string, maxRows = 500): string[][] {
  const p = path.join(importDir, filename);
  if (!fs.existsSync(p)) return [];
  return parseCsv(fs.readFileSync(p, 'utf8')).slice(0, maxRows);
}

const props = toRows(
  db
    .prepare(
      `SELECT code, name_en, name_ja, region, beds24_property_id, beds24_room_id, checkin_time, checkout_time, active
       FROM properties ORDER BY region, code`
    )
    .all() as Array<Record<string, unknown>>
);

const resActive = toRows(
  db
    .prepare(
      `SELECT r.beds24_ref, r.reservation_no, p.name_en AS property, r.status, r.ota,
              r.checkin, r.checkout, r.nights, r.guest_first, r.guest_last, r.guest_lang,
              r.adults, r.children, r.act_ttl, r.clean_status, r.subtotal, r.cleaning_fee,
              r.commission, r.payout, r.act_clean, r.mgmt_fee, r.margin
       FROM reservations r JOIN properties p ON p.id = r.property_id
       WHERE r.status = 'confirmed'
       ORDER BY r.checkin ASC`
    )
    .all() as Array<Record<string, unknown>>
);

const enquiries = toRows(
  db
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
    .all() as Array<Record<string, unknown>>
);

const resArchive = toRows(
  db
    .prepare(
      `SELECT r.beds24_ref, r.reservation_no, p.name_en AS property, r.ota,
              r.checkin, r.checkout, r.nights, r.guest_first, r.guest_last,
              r.clean_status, r.subtotal, r.commission, r.payout, r.act_clean, r.mgmt_fee, r.margin
       FROM reservations r JOIN properties p ON p.id = r.property_id
       WHERE r.status = 'archived'
       ORDER BY r.checkout DESC LIMIT 500`
    )
    .all() as Array<Record<string, unknown>>
);

const resXxl = toRows(
  db
    .prepare(
      `SELECT r.beds24_ref, r.reservation_no, p.name_en AS property, r.ota,
              r.checkin, r.checkout, r.nights, r.guest_first, r.guest_last, r.payout
       FROM reservations r JOIN properties p ON p.id = r.property_id
       WHERE r.status = 'cancelled'
       ORDER BY r.checkin DESC LIMIT 500`
    )
    .all() as Array<Record<string, unknown>>
);

const messages = toRows(
  db
    .prepare(
      `SELECT m.id, m.beds24_message_id, r.beds24_ref, p.name_en AS property, m.direction, m.sent_at, substr(m.body_original, 1, 500) AS body
       FROM messages m
       JOIN reservations r ON r.id = m.reservation_id
       JOIN properties p ON p.id = r.property_id
       ORDER BY m.sent_at DESC LIMIT 500`
    )
    .all() as Array<Record<string, unknown>>
);

const templates = toRows(
  db
    .prepare(
      `SELECT t.scope, COALESCE(p.name_en, 'GLOBAL') AS property, t.template_key, t.language, t.timing_rule, t.version, t.body
       FROM templates t LEFT JOIN properties p ON p.id = t.property_id
       ORDER BY t.scope, property, t.template_key, t.language`
    )
    .all() as Array<Record<string, unknown>>
);

const kb = toRows(
  db
    .prepare(
      `SELECT k.record_code, k.scope, COALESCE(p.name_en, k.region, 'GLOBAL') AS target, k.category,
              CASE WHEN k.needs_review = 1 THEN 'Needs Review' ELSE 'Verified' END AS review_status,
              k.question, k.answer_en, k.answer_ja, k.review_note
       FROM kb_entries k LEFT JOIN properties p ON p.id = k.property_id
       WHERE k.status = 'active'
       ORDER BY target, k.needs_review DESC, k.category`
    )
    .all() as Array<Record<string, unknown>>
);

const audit = toRows(
  db
    .prepare(`SELECT id, created_at, actor_email, action, entity_type, entity_id FROM audit_log ORDER BY id DESC LIMIT 300`)
    .all() as Array<Record<string, unknown>>
);

const mVar = readCsvTab('M_Var.csv', 300);
const config = readCsvTab('Config.csv', 300);

const ops = [
  { tab: 'Properties', data: props },
  { tab: 'Reservations_Active', data: resActive },
  {
    tab: 'Enquiries',
    data: enquiries.length
      ? enquiries
      : [
          [
            'beds24_ref',
            'reservation_no',
            'property',
            'enquiry_status',
            'ota',
            'checkin',
            'checkout',
            'nights',
            'guest_first',
            'guest_last',
            'guest_lang',
            'adults',
            'children',
            'needs_reply',
            'reply_not_required',
            'received_at',
            'last_message_at',
            'retired_at',
          ],
        ],
  },
  { tab: 'Reservations_Archive', data: resArchive },
  { tab: 'Res_Xxl', data: resXxl },
  { tab: 'Messages', data: messages.length ? messages : [['id', 'beds24_message_id', 'beds24_ref', 'property', 'direction', 'sent_at', 'body']] },
  { tab: 'Templates', data: templates },
  { tab: 'Knowledge_Base', data: kb },
  { tab: 'M_Var', data: mVar },
  { tab: 'Config', data: config },
  { tab: 'Audit_Log', data: audit },
]
  .filter((x) => x.data.length > 0)
  .map((x) => ({ op: 'write', range: `${x.tab}!A1`, data: x.data }));

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(ops));
console.log('Prepared mirror batch tabs:', ops.map((o) => `${o.range} (${o.data.length} rows)`).join(', '));
