import { getDb } from './index';
import { hashPassword } from '../services/auth';
import { DEFAULT_SETTINGS, updateSettings } from '../services/settings';
import { STAGE_KEYS, TEMPLATE_KEYS, type TemplateKey } from '../types';

const PROPERTIES = [
  { code: 'LARC201', name_en: "L'Arc 201", name_ja: 'ラルク 201', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'LARC202', name_en: "L'Arc 202", name_ja: 'ラルク 202', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'LARC203', name_en: "L'Arc 203", name_ja: 'ラルク 203', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'LARC303', name_en: "L'Arc 303", name_ja: 'ラルク 303', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'LILAC', name_en: 'Lilac', name_ja: 'ライラック', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'LAVENDER', name_en: 'Lavender', name_ja: 'ラベンダー', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'ODORI501', name_en: 'Odori 501', name_ja: '大通 501', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'ODORI601', name_en: 'Odori 601', name_ja: '大通 601', region: 'Sapporo', ci: '15:00', co: '10:00' },
  { code: 'PIER6-101', name_en: 'Pier 6 · 101', name_ja: 'ピア6 · 101', region: 'Otaru', ci: '15:00', co: '10:00' },
  { code: 'PIER6-103', name_en: 'Pier 6 · 103', name_ja: 'ピア6 · 103', region: 'Otaru', ci: '15:00', co: '10:00' },
  { code: 'PIER6-202', name_en: 'Pier 6 · 202', name_ja: 'ピア6 · 202', region: 'Otaru', ci: '15:00', co: '10:00' },
  { code: 'PIER6-203', name_en: 'Pier 6 · 203', name_ja: 'ピア6 · 203', region: 'Otaru', ci: '15:00', co: '10:00' },
  { code: 'TOKINOMA', name_en: 'Tokinoma', name_ja: 'トキノマ', region: 'Furano', ci: '15:00', co: '10:00' },
  { code: 'SHIRAKABA', name_en: 'Shirakaba', name_ja: 'シラカバ', region: 'Furano', ci: '15:00', co: '10:00' },
];

const GLOBAL_TEMPLATES_EN: Record<TemplateKey, { timing: string; body: string }> = {
  R_Cfm: {
    timing: 'On booking confirmation',
    body: 'Hi {{guest_first}},\n\nThank you for booking {{property_name}} ({{checkin_date}} – {{checkout_date}}). Please let us know if you have any questions before your stay.',
  },
  ID_Chk: {
    timing: '12 days before check-in',
    body: 'Hi {{guest_display_name}},\n\nYour stay at {{property_name}} begins on {{checkin_date}} (check-in from {{checkin_time}}). Please complete guest registration using the link sent earlier.',
  },
  ID_Remind: {
    timing: '7 days before check-in (if registration pending)',
    body: 'Hi {{guest_display_name}},\n\nFriendly reminder to complete your pre-check-in registration for {{property_name}} so we can send your arrival guide promptly.',
  },
  ID_Ok: {
    timing: 'After ID verification',
    body: 'Hi {{guest_display_name}},\n\nThank you — your guest registration for {{property_name}} is complete. We will send your arrival details shortly before check-in.',
  },
  Chk_In: {
    timing: '1 day before check-in',
    body: 'Hi {{guest_display_name}},\n\nHere are your arrival details for {{property_name}}.\nCheck-in: {{checkin_date}} from {{checkin_time}}\nCheck-out: {{checkout_date}} by {{checkout_time}}\n\nSafe travels!',
  },
  Arr_Chk: {
    timing: 'Check-in evening',
    body: 'Hi {{guest_display_name}},\n\nWe hope you arrived smoothly at {{property_name}}. Please message us anytime if anything needs attention.',
  },
  Mid_Stay: {
    timing: 'Mid-stay check-in',
    body: 'Hi {{guest_display_name}},\n\nHope you are enjoying your stay at {{property_name}}. Let us know if you need fresh towels or local recommendations.',
  },
  Chk_Out: {
    timing: '1 day before check-out',
    body: 'Hi {{guest_display_name}},\n\nCheck-out from {{property_name}} is tomorrow ({{checkout_date}}) by {{checkout_time}}. Please turn off lights and heating before leaving. Safe onward travels!',
  },
  Review_ABB: {
    timing: '1 day after check-out (Airbnb)',
    body: 'Hi {{guest_first}},\n\nThank you for staying at {{property_name}}! If you enjoyed your stay, we would truly appreciate a short review on Airbnb.',
  },
  Review_BKG: {
    timing: '1 day after check-out (Booking.com)',
    body: 'Hi {{guest_first}},\n\nThank you for staying at {{property_name}}! We would be grateful if you could share a quick review on Booking.com.',
  },
};

const GLOBAL_TEMPLATES_JA: Record<TemplateKey, string> = {
  R_Cfm: '{{guest_display_name}}\n\n{{property_name_ja}}（{{checkin_date}}〜{{checkout_date}}）のご予約ありがとうございます。ご不明点がございましたらお気軽にご連絡ください。',
  ID_Chk: '{{guest_display_name}}\n\n{{checkin_date}}からの{{property_name_ja}}ご滞在が近づいてまいりました（チェックイン {{checkin_time}}〜）。事前チェックイン手続きをお願いいたします。',
  ID_Remind: '{{guest_display_name}}\n\n{{property_name_ja}}の事前チェックイン手続きのリマインドです。完了後に入室案内をお送りいたします。',
  ID_Ok: '{{guest_display_name}}\n\n事前チェックインのご登録ありがとうございます。チェックイン前日に入室案内をお送りいたします。',
  Chk_In: '{{guest_display_name}}\n\n{{property_name_ja}}の入室案内をお送りいたします。\nチェックイン: {{checkin_date}} {{checkin_time}}〜\nチェックアウト: {{checkout_date}} {{checkout_time}}まで',
  Arr_Chk: '{{guest_display_name}}\n\n{{property_name_ja}}へ無事にご入室いただけましたでしょうか。何かございましたらお気軽にお知らせください。',
  Mid_Stay: '{{guest_display_name}}\n\n{{property_name_ja}}でのご滞在はいかがでしょうか。追加タオル等が必要でしたらお知らせください。',
  Chk_Out: '{{guest_display_name}}\n\n明日（{{checkout_date}}）{{checkout_time}}がチェックアウトとなります。ご退室時は照明・暖房の電源をお切りください。',
  Review_ABB: '{{guest_display_name}}\n\n{{property_name_ja}}をご利用いただきありがとうございました。よろしければAirbnbにてレビューをご投稿いただけますと幸いです。',
  Review_BKG: '{{guest_display_name}}\n\n{{property_name_ja}}をご利用いただきありがとうございました。よろしければBooking.comにてクチコミをご投稿いただけますと幸いです。',
};

function offsetDate(days: number): string {
  const d = new Date(Date.now() + 9 * 3600_000 + days * 86400_000);
  return d.toISOString().slice(0, 10);
}

export function seedDatabase(options: { forceDemoData?: boolean } = {}): {
  properties: number;
  users: number;
  reservations: number;
} {
  const db = getDb();

  // 1. Seed properties
  const insertProp = db.prepare(
    `INSERT OR IGNORE INTO properties (code, name_en, name_ja, region, checkin_time, checkout_time, variables_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const p of PROPERTIES) {
    insertProp.run(
      p.code,
      p.name_en,
      p.name_ja,
      p.region,
      p.ci,
      p.co,
      JSON.stringify({ parking_note: 'Paid coin parking 2 min walk', luggage_from: '12:00' })
    );
  }

  const propRows = db.prepare('SELECT id, code, region FROM properties').all() as Array<{
    id: number;
    code: string;
    region: string;
  }>;
  const byCode = new Map(propRows.map((p) => [p.code, p.id]));

  // 2. Seed initial Owner & Sapporo JA Manager accounts (dev-local credentials)
  const insertUser = db.prepare(
    `INSERT OR IGNORE INTO users (email, name, password_hash, role, ui_lang, can_post_prices)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  insertUser.run('owner@str.local', 'Admin', hashPassword('owner-local-dev'), 'owner', 'en', 1);
  insertUser.run('sapporo@str.local', 'Sapporo Manager', hashPassword('sapporo-local-dev'), 'manager', 'ja', 0);

  const manager = db.prepare(`SELECT id FROM users WHERE email = 'sapporo@str.local'`).get() as
    | { id: number }
    | undefined;
  if (manager) {
    const link = db.prepare('INSERT OR IGNORE INTO user_properties (user_id, property_id) VALUES (?, ?)');
    for (const p of propRows.filter((x) => x.region === 'Sapporo')) {
      link.run(manager.id, p.id);
    }
  }

  // 3. Seed default settings (safe shadow mode ON by default)
  const existingSettings = db.prepare('SELECT COUNT(*) AS c FROM settings').get() as { c: number };
  if (existingSettings.c === 0) {
    updateSettings(db, DEFAULT_SETTINGS, 'system@seed');
  }

  // 4. Seed global templates + 2 sample property overrides
  const insertTpl = db.prepare(
    `INSERT OR IGNORE INTO templates (scope, property_id, template_key, language, timing_rule, body, version, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, 1, 'system@seed')`
  );
  for (const key of TEMPLATE_KEYS) {
    insertTpl.run('global', null, key, 'en', GLOBAL_TEMPLATES_EN[key].timing, GLOBAL_TEMPLATES_EN[key].body);
    insertTpl.run('global', null, key, 'ja', GLOBAL_TEMPLATES_EN[key].timing, GLOBAL_TEMPLATES_JA[key]);
  }

  const larc201Id = byCode.get('LARC201');
  const lilacId = byCode.get('LILAC');
  if (larc201Id) {
    insertTpl.run(
      'property',
      larc201Id,
      'Chk_In',
      'en',
      '1 day before check-in',
      'Hi {{guest_display_name}},\n\nWelcome to {{property_name}}! Building auto-lock instructions are attached in your check-in guide. Early luggage drop-off is available from {{luggage_from}} in the 1F locker area.\nCheck-in: {{checkin_date}} from {{checkin_time}}.'
    );
  }
  if (lilacId) {
    insertTpl.run(
      'property',
      lilacId,
      'Chk_Out',
      'en',
      '1 day before check-out',
      'Hi {{guest_display_name}},\n\nCheck-out from {{property_name}} is tomorrow ({{checkout_date}}) by {{checkout_time}}. Please leave the parking permit on the entrance shelf and turn off the living room stove heater before leaving.'
    );
  }

  // 5. Seed representative zero-PII reservations, threads, KB entries, proposals & bootstrap Q&A
  const resCount = db.prepare('SELECT COUNT(*) AS c FROM reservations').get() as { c: number };
  if (resCount.c === 0 || options.forceDemoData) {
    const sampleReservations = [
      {
        ref: 'DEMO-1001',
        no: 'HM-DEMO-01',
        code: 'LARC201',
        status: 'confirmed',
        ota: 'ABB',
        ci: offsetDate(1),
        co: offsetDate(4),
        guestFirst: 'Alex',
        guestLast: 'Sample',
        lang: 'en',
        adults: 2,
        payout: 54000,
        clean: 'N_Send',
        needsReply: 1,
        dueStage: 'Chk_In',
        messages: [
          {
            dir: 'guest',
            body: 'Hi! Our flight lands at New Chitose at 10:30. Can we drop our suitcases before 3pm?',
            ja: 'こんにちは！10:30に新千歳空港に到着します。15時前に荷物を預けられますか？',
            hoursAgo: 2,
          },
        ],
      },
      {
        ref: 'DEMO-1002',
        no: 'BK-DEMO-02',
        code: 'LILAC',
        status: 'confirmed',
        ota: 'BKG',
        ci: offsetDate(-2),
        co: offsetDate(1),
        guestFirst: 'Kenji',
        guestLast: 'Demo',
        lang: 'ja',
        adults: 4,
        payout: 78500,
        clean: 'Schd',
        needsReply: 0,
        dueStage: 'Chk_Out',
        messages: [
          {
            dir: 'host',
            body: 'ライラックへようこそ！快適にお過ごしいただけていますでしょうか。',
            ja: 'ライラックへようこそ！快適にお過ごしいただけていますでしょうか。',
            hoursAgo: 24,
          },
          {
            dir: 'guest',
            body: 'とても快適です！ありがとうございます。',
            ja: 'とても快適です！ありがとうございます。',
            hoursAgo: 20,
          },
        ],
      },
      {
        ref: 'DEMO-1003',
        no: 'HM-DEMO-03',
        code: 'ODORI501',
        status: 'confirmed',
        ota: 'ABB',
        ci: offsetDate(-3),
        co: offsetDate(0),
        guestFirst: 'Mei',
        guestLast: 'Test',
        lang: 'zh-TW',
        adults: 2,
        payout: 42000,
        clean: 'N_Send',
        needsReply: 0,
        dueStage: null,
        messages: [
          {
            dir: 'guest',
            body: 'We have checked out and locked the door. Thanks for a wonderful stay!',
            ja: 'チェックアウトして施錠しました。素敵な滞在をありがとうございました！',
            hoursAgo: 1,
          },
        ],
      },
      {
        ref: 'DEMO-1004',
        no: 'HM-DEMO-04',
        code: 'PIER6-202',
        status: 'confirmed',
        ota: 'ABB',
        ci: offsetDate(5),
        co: offsetDate(8),
        guestFirst: 'Daniel',
        guestLast: 'Demo',
        lang: 'en',
        adults: 3,
        payout: 69000,
        clean: 'N_Send',
        needsReply: 1,
        dueStage: 'ID_Chk',
        messages: [
          {
            dir: 'guest',
            body: 'Is there free parking on site for a rental SUV, or a nearby lot you recommend?',
            ja: 'レンタカーのSUV用に敷地内無料駐車場はありますか？近くのコインパーキングのおすすめはありますか？',
            hoursAgo: 3,
          },
        ],
      },
      {
        ref: 'DEMO-1005',
        no: 'ENQ-DEMO-05',
        code: 'LAVENDER',
        status: 'enquiry',
        ota: 'ABB',
        ci: offsetDate(14),
        co: offsetDate(18),
        guestFirst: 'Chloe',
        guestLast: 'Enquiry',
        lang: 'en',
        adults: 5,
        payout: 96000,
        clean: 'N_Send',
        needsReply: 1,
        dueStage: null,
        messages: [
          {
            dir: 'guest',
            body: 'Hi, do you provide a baby crib and high chair for an infant?',
            ja: 'こんにちは、乳児用のベビーベッドとハイチェアはありますか？',
            hoursAgo: 5,
          },
        ],
      },
      {
        ref: 'DEMO-1006',
        no: 'BK-DEMO-06',
        code: 'TOKINOMA',
        status: 'confirmed',
        ota: 'BKG',
        ci: offsetDate(12),
        co: offsetDate(15),
        guestFirst: 'Hannah',
        guestLast: 'Future',
        lang: 'en',
        adults: 2,
        payout: 88000,
        clean: 'N_Send',
        needsReply: 0,
        dueStage: null,
        messages: [
          {
            dir: 'host',
            body: 'Thank you for booking Tokinoma! Please let us know if you have any questions.',
            ja: 'トキノマのご予約ありがとうございます。ご不明点があればお知らせください。',
            hoursAgo: 48,
          },
        ],
      },
    ];

    const insertRes = db.prepare(
      `INSERT OR IGNORE INTO reservations (
         beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
         guest_first, guest_last, guest_lang, adults, payout, clean_status, needs_reply, manual_notes
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertStage = db.prepare(
      `INSERT OR IGNORE INTO reservation_stages (reservation_id, stage_key, state, sent_at)
       VALUES (?, ?, ?, ?)`
    );
    const insertMsg = db.prepare(
      `INSERT INTO messages (reservation_id, direction, source, sent_at, body_original, body_ja, source_lang, translation_status)
       VALUES (?, ?, 'demo_seed', ?, ?, ?, ?, 'done')`
    );

    for (const s of sampleReservations) {
      const propId = byCode.get(s.code);
      if (!propId) continue;
      const nights = Math.max(1, Math.round((Date.parse(s.co) - Date.parse(s.ci)) / 86400_000));
      const info = insertRes.run(
        s.ref,
        s.no,
        propId,
        s.status,
        s.ota,
        s.ci,
        s.co,
        nights,
        s.guestFirst,
        s.guestLast,
        s.lang,
        s.adults,
        s.payout,
        s.clean,
        s.needsReply,
        ''
      );
      if (Number(info.changes) === 0) continue;
      const resId = Number(info.lastInsertRowid);

      for (const stage of STAGE_KEYS) {
        const state =
          stage === 'R_Cfm' && s.status === 'confirmed'
            ? 'Y_Sent'
            : s.dueStage === stage
              ? 'Draft'
              : 'N_Send';
        insertStage.run(resId, stage, state, state === 'Y_Sent' ? new Date(Date.now() - 86400_000).toISOString() : null);
      }

      for (const m of s.messages) {
        const ts = new Date(Date.now() - m.hoursAgo * 3600_000).toISOString();
        insertMsg.run(resId, m.dir, ts, m.body, m.ja, s.lang);
      }
    }

    // Seed structured KB entries
    const kbCount = db.prepare('SELECT COUNT(*) AS c FROM kb_entries').get() as { c: number };
    if (kbCount.c === 0) {
      const insertKb = db.prepare(
        `INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, source_type, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'bootstrap', 'system@seed')`
      );
      insertKb.run(
        'global',
        null,
        null,
        'checkin',
        'What are standard check-in and check-out times?',
        'Standard check-in is from 15:00 and check-out is by 10:00. Early check-in or late check-out depends on same-day cleaning schedules.',
        '標準のチェックインは15:00から、チェックアウトは10:00までです。アーリーチェックイン・レイトチェックアウトは当日の清掃状況により異なります。'
      );
      if (larc201Id) {
        insertKb.run(
          'property',
          null,
          larc201Id,
          'luggage',
          'Can guests drop off luggage before 15:00 at L’Arc 201?',
          'Yes — luggage can be dropped off from 12:00 inside the designated 1F luggage locker area once cleaning begins.',
          'はい、清掃開始後の12:00から1階指定ロッカーエリアにお荷物を預けていただけます。'
        );
      }
      insertKb.run(
        'region',
        'Sapporo',
        null,
        'house_rules',
        'How should guests separate garbage in Sapporo?',
        'Please separate burnable trash, plastic packaging, and cans/bottles into the labelled kitchen bins. Do not leave bags in the hallway.',
        '燃えるゴミ・プラスチック・缶びんをキッチンの分別ゴミ箱に分けてください。廊下には置かないでください。'
      );
    }

    // Seed 2 pending KB proposals to illustrate the closed-loop workflow
    const propCount = db.prepare('SELECT COUNT(*) AS c FROM kb_proposals').get() as { c: number };
    if (propCount.c === 0 && lilacId) {
      db.prepare(
        `INSERT INTO kb_proposals (scope, property_id, category, question, proposed_answer_en, proposed_answer_ja, rationale, status)
         VALUES ('property', ?, 'parking', 'Where is the closest overnight parking to Lilac?',
                 'There is a 24h coin parking lot 2 minutes on foot east of Lilac (¥1,200 max / 24h). No reservation required.',
                 'ライラックから東へ徒歩2分に24時間コインパーキング（最大1,200円/24時間、予約不要）があります。',
                 'Extracted from a recent guest parking question and your confirmed answer.',
                 'pending')`
      ).run(lilacId);
    }

    // Seed 3 Bootstrap Q&A questions
    const bootCount = db.prepare('SELECT COUNT(*) AS c FROM kb_bootstrap_questions').get() as { c: number };
    if (bootCount.c === 0) {
      const insBoot = db.prepare(
        `INSERT INTO kb_bootstrap_questions (property_id, scope, topic, question, context_snippet, status)
         VALUES (?, ?, ?, ?, ?, 'pending')`
      );
      insBoot.run(
        byCode.get('LAVENDER') ?? null,
        'property',
        'Baby gear',
        'Do you provide a baby crib or high chair at Lavender, and is advance notice required?',
        'Frequent enquiry topic; not yet documented in the new Knowledge Base.'
      );
      insBoot.run(
        byCode.get('PIER6-202') ?? null,
        'property',
        'Parking',
        'Does Pier 6 have dedicated on-site SUV parking or a recommended nearby lot?',
        'Guest asked about rental SUV parking; add verified answer once so AI drafts stay accurate.'
      );
      insBoot.run(
        null,
        'global',
        'Winter heating',
        'What standard winter heating & pipe-freeze precaution should guests follow when stepping out?',
        'Seasonal Hokkaido policy across properties.'
      );
    }
  }

  const finalCounts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM properties) AS properties,
         (SELECT COUNT(*) FROM users) AS users,
         (SELECT COUNT(*) FROM reservations) AS reservations`
    )
    .get() as { properties: number; users: number; reservations: number };

  return finalCounts;
}

// Allow running directly via `npm run seed`
if (require.main === module) {
  const result = seedDatabase();
  console.log('Seed complete:', result);
}
