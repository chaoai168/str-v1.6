/**
 * Lightweight stdin receiver executed on `str-v15-vm` over gcloud SSH by `refresh-comps-macmini.ts --push-cloud`.
 * Writes competitor availability, base nightly quotes, and live progress directly into SQLite safely.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = path.resolve(process.cwd(), 'data/str-unified.sqlite');

async function main() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) process.exit(0);

  const payload = JSON.parse(raw) as {
    type: 'progress' | 'comp_data';
    progress?: Record<string, unknown>;
    propertyCode?: string;
    slot?: number;
    cleaningFee?: number | null;
    availability?: Array<{ date: string; available: boolean }>;
    quotes?: Array<{ date: string; nightRate: number | null; cleaningFee?: number | null }>;
  };

  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`Database not found at ${DB_PATH}`);
  }
  const db = new DatabaseSync(DB_PATH);
  const now = new Date().toISOString();

  if (payload.type === 'progress' && payload.progress) {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('comp_refresh_status', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(payload.progress), now);
    console.log('OK progress');
    return;
  }

  if (payload.type === 'comp_data' && payload.propertyCode && payload.slot) {
    const prop = db
      .prepare('SELECT id FROM properties WHERE code = ? AND active = 1')
      .get(payload.propertyCode) as { id: number } | undefined;
    if (!prop) throw new Error(`Unknown propertyCode: ${payload.propertyCode}`);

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

      for (const a of payload.availability || []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date)) continue;
        upsertAvail.run(prop.id, payload.slot, a.date, a.available ? 1 : 0, now);
      }
      for (const q of payload.quotes || []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date)) continue;
        upsertQuote.run(prop.id, payload.slot, q.date, q.nightRate, q.cleaningFee ?? payload.cleaningFee ?? null, now);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    console.log(`OK comp_data ${payload.propertyCode}#${payload.slot}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
