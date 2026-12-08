/**
 * Side-by-side live quality benchmark comparing the owner's actual 5-month replies
 * against the upgraded `generateGuestReplyDraft` (`gemini-4-neon`, `medium` effort).
 *
 * Usage on `str-v15-vm` (where `agy` CLI is authenticated):
 *   npx tsx scripts/benchmark-ai-draft.ts --limit=8
 *
 * Read-only: never writes to the live database.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { generateGuestReplyDraft } from '../src/lib/services/ai';
import { getActiveFaqsForAi, getActiveKbForProperty } from '../src/lib/services/kb';
import type { MessageLang, MessageRecord } from '../src/lib/types';

async function main() {
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = Math.max(1, Math.min(20, Number(limitArg?.split('=')[1] || 8)));
  const dbPath = path.resolve(process.cwd(), 'data', 'str-unified.sqlite');
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database not found at ${dbPath}`);
  }

  // Copy to temp path so we never touch the live WAL handle
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-ai-bench-'));
  const tmpDb = path.join(tmpDir, 'bench.sqlite');
  fs.copyFileSync(dbPath, tmpDb);
  const db = new DatabaseSync(tmpDb, { readOnly: true });

  try {
    const rows = db
      .prepare(
        `SELECT m.id, m.reservation_id, m.direction, m.body_original, m.sent_at,
                r.status, r.ota, r.guest_lang, r.guest_first, r.guest_last,
                r.checkin, r.checkout, r.nights, r.adults, r.children, r.act_ttl,
                p.id AS property_id, p.code AS prop_code, p.name_en AS prop_name,
                p.name_ja AS prop_name_ja, p.region, p.checkin_time, p.checkout_time, p.variables_json
         FROM messages m
         JOIN reservations r ON r.id = m.reservation_id
         JOIN properties p ON p.id = r.property_id
         WHERE m.sent_at >= '2026-07-07'
           AND p.code IN ('TOKINOMA', 'SHIRAKABA', 'PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203')
         ORDER BY m.reservation_id ASC, m.sent_at ASC, m.id ASC`
      )
      .all() as Array<Record<string, any>>;

    const byRes = new Map<number, Array<Record<string, any>>>();
    for (const r of rows) {
      if (!byRes.has(r.reservation_id)) byRes.set(r.reservation_id, []);
      byRes.get(r.reservation_id)!.push(r);
    }

    const candidates: Array<{ meta: Record<string, any>; threadBefore: MessageRecord[]; ownerReply: string }> = [];
    for (const msgs of byRes.values()) {
      for (let i = 0; i < msgs.length - 1; i++) {
        if (msgs[i].direction === 'guest' && msgs[i + 1].direction === 'host') {
          const g = String(msgs[i].body_original || '').trim();
          const h = String(msgs[i + 1].body_original || '').trim();
          if (g.length < 20 || h.length < 40 || h.length > 750) continue;
          if (/house manual|entrance door code|passport|id@hokkaidoseasons|5-star review/i.test(h)) continue;
          const threadBefore = msgs.slice(0, i + 1).map((m) => ({
            id: m.id,
            reservation_id: m.reservation_id,
            beds24_message_id: null,
            direction: m.direction,
            source: 'beds24',
            body_original: m.body_original,
            body_en: null,
            body_ja: null,
            source_lang: m.guest_lang || 'en',
            translation_status: 'none',
            sent_at: m.sent_at,
            created_at: m.sent_at,
          })) as unknown as MessageRecord[];
          candidates.push({ meta: msgs[i], threadBefore, ownerReply: h });
        }
      }
    }

    const step = Math.max(1, Math.floor(candidates.length / limit));
    const selected = candidates.filter((_, idx) => idx % step === 0).slice(0, limit);
    console.log(`Benchmarking ${selected.length} real 5-month guest enquiries (out of ${candidates.length} candidates)...\n`);

    for (let i = 0; i < selected.length; i++) {
      const item = selected[i];
      const m = item.meta;
      const lang = (m.guest_lang || 'en') as MessageLang;
      const kbEntries = getActiveKbForProperty(db, m.property_id, m.region);
      const faqs = getActiveFaqsForAi(db, m.property_id, lang);
      let vars: Record<string, string> = {};
      try {
        vars = JSON.parse(m.variables_json || '{}');
      } catch {
        vars = {};
      }

      const res = await generateGuestReplyDraft({
        propertyCode: m.prop_code,
        propertyName: vars.property_name || m.prop_name,
        propertyNameJa: m.prop_name_ja,
        checkin: m.checkin,
        checkout: m.checkout,
        nights: m.nights,
        adults: m.adults,
        children: m.children,
        actTtl: m.act_ttl,
        status: m.status,
        ota: m.ota,
        checkinTime: m.checkin_time || '15:00',
        checkoutTime: m.checkout_time || '10:00',
        propertyVariables: vars,
        guestFirst: m.guest_first || 'Guest',
        guestLast: m.guest_last || '',
        language: lang,
        thread: item.threadBefore,
        kbEntries,
        faqs,
        model: 'gemini-4-neon',
        effort: 'medium',
        allowFallback: false,
      });

      const lastGuest = item.threadBefore[item.threadBefore.length - 1].body_original.replace(/\s+/g, ' ').trim();
      console.log(`================ CASE ${i + 1}/${selected.length} [${m.prop_code} | ${m.status} | ${lang}] ================`);
      console.log(`GUEST: ${lastGuest}`);
      console.log(`--- OWNER REPLY ---\n${item.ownerReply}`);
      console.log(`--- AI DRAFT (${res.model} · ${res.effort} · ${(res.durationMs / 1000).toFixed(1)}s · ${res.usedKbIds.length} KB) ---\n${res.draft}\n`);
    }
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
