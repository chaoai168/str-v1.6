import type { DatabaseSync } from 'node:sqlite';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'stage1_unified_core',
    sql: `
      CREATE TABLE IF NOT EXISTS properties (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        name_en TEXT NOT NULL,
        name_ja TEXT NOT NULL,
        region TEXT NOT NULL,
        beds24_property_id TEXT,
        beds24_room_id TEXT,
        checkin_time TEXT NOT NULL DEFAULT '15:00',
        checkout_time TEXT NOT NULL DEFAULT '10:00',
        variables_json TEXT NOT NULL DEFAULT '{}',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_properties_region ON properties(region);
      CREATE INDEX IF NOT EXISTS idx_properties_b24 ON properties(beds24_property_id, beds24_room_id);

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('owner', 'manager', 'cleaner')),
        ui_lang TEXT NOT NULL DEFAULT 'en' CHECK(ui_lang IN ('en', 'ja')),
        can_post_prices INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS user_properties (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, property_id)
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_label TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        beds24_ref TEXT NOT NULL UNIQUE,
        reservation_no TEXT NOT NULL,
        property_id INTEGER NOT NULL REFERENCES properties(id),
        status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed', 'enquiry', 'cancelled', 'archived')),
        ota TEXT NOT NULL DEFAULT 'ABB',
        checkin TEXT NOT NULL,
        checkout TEXT NOT NULL,
        nights INTEGER NOT NULL DEFAULT 1,
        guest_first TEXT NOT NULL,
        guest_last TEXT NOT NULL DEFAULT '',
        guest_lang TEXT NOT NULL DEFAULT 'en',
        adults INTEGER NOT NULL DEFAULT 2,
        children INTEGER NOT NULL DEFAULT 0,
        infants INTEGER NOT NULL DEFAULT 0,
        phone TEXT,
        email TEXT,
        country TEXT,
        payout REAL,
        subtotal REAL,
        cleaning_fee REAL,
        commission REAL,
        mgmt_fee REAL,
        margin REAL,
        clean_status TEXT NOT NULL DEFAULT 'N_Send' CHECK(clean_status IN ('N_Send', 'Schd', 'Skip', 'Done')),
        reply_not_required INTEGER NOT NULL DEFAULT 0,
        needs_reply INTEGER NOT NULL DEFAULT 0,
        manual_notes TEXT NOT NULL DEFAULT '',
        modified_at TEXT NOT NULL DEFAULT (datetime('now')),
        synced_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_res_property_status ON reservations(property_id, status);
      CREATE INDEX IF NOT EXISTS idx_res_dates ON reservations(checkin, checkout);
      CREATE INDEX IF NOT EXISTS idx_res_needs_reply ON reservations(needs_reply, reply_not_required);

      CREATE TABLE IF NOT EXISTS reservation_stages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
        stage_key TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'N_Send',
        sent_at TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_by TEXT,
        UNIQUE(reservation_id, stage_key)
      );

      CREATE INDEX IF NOT EXISTS idx_stages_res ON reservation_stages(reservation_id);

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        beds24_message_id TEXT UNIQUE,
        reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
        direction TEXT NOT NULL CHECK(direction IN ('guest', 'host')),
        source TEXT NOT NULL DEFAULT 'beds24',
        sent_at TEXT NOT NULL,
        body_original TEXT NOT NULL,
        body_en TEXT,
        body_ja TEXT,
        source_lang TEXT,
        translation_status TEXT NOT NULL DEFAULT 'none' CHECK(translation_status IN ('none', 'pending', 'done', 'failed')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_messages_res_time ON messages(reservation_id, sent_at);

      CREATE TABLE IF NOT EXISTS drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
        template_key TEXT,
        origin TEXT NOT NULL DEFAULT 'manual' CHECK(origin IN ('template', 'ai', 'manual')),
        template_hash TEXT,
        language TEXT NOT NULL DEFAULT 'en',
        body TEXT NOT NULL,
        body_ja TEXT,
        state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft', 'sending', 'sent', 'failed', 'check')),
        idempotency_key TEXT UNIQUE,
        beds24_message_id TEXT,
        error_detail TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_drafts_res_state ON drafts(reservation_id, state);

      CREATE TABLE IF NOT EXISTS templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL CHECK(scope IN ('global', 'property')),
        property_id INTEGER REFERENCES properties(id) ON DELETE CASCADE,
        template_key TEXT NOT NULL,
        language TEXT NOT NULL,
        timing_rule TEXT NOT NULL DEFAULT 'Manual',
        body TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_templates_unique
        ON templates(scope, COALESCE(property_id, 0), template_key, language);

      CREATE TABLE IF NOT EXISTS kb_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL CHECK(scope IN ('global', 'region', 'property')),
        region TEXT,
        property_id INTEGER REFERENCES properties(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        question TEXT NOT NULL,
        answer_en TEXT NOT NULL,
        answer_ja TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
        source_type TEXT NOT NULL DEFAULT 'manual' CHECK(source_type IN ('bootstrap', 'guest_loop', 'manual')),
        source_ref TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_kb_scope ON kb_entries(status, scope, property_id, region);

      CREATE TABLE IF NOT EXISTS kb_proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL CHECK(scope IN ('global', 'region', 'property')),
        region TEXT,
        property_id INTEGER REFERENCES properties(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        question TEXT NOT NULL,
        proposed_answer_en TEXT NOT NULL,
        proposed_answer_ja TEXT,
        source_reservation_id INTEGER REFERENCES reservations(id) ON DELETE SET NULL,
        source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
        target_kb_id INTEGER REFERENCES kb_entries(id) ON DELETE SET NULL,
        rationale TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'dismissed')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        reviewed_by TEXT,
        reviewed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_kb_proposals_status ON kb_proposals(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS kb_bootstrap_questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id INTEGER REFERENCES properties(id) ON DELETE CASCADE,
        scope TEXT NOT NULL DEFAULT 'property' CHECK(scope IN ('global', 'region', 'property')),
        topic TEXT NOT NULL,
        question TEXT NOT NULL,
        context_snippet TEXT,
        answer TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'answered', 'skipped')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        answered_at TEXT
      );

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        lane TEXT NOT NULL CHECK(lane IN ('fast', 'normal', 'slow')),
        action TEXT NOT NULL,
        target_label TEXT NOT NULL,
        reservation_id INTEGER REFERENCES reservations(id) ON DELETE SET NULL,
        property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
        idempotency_key TEXT UNIQUE,
        status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'check')),
        started_at TEXT,
        finished_at TEXT,
        duration_ms INTEGER,
        summary TEXT,
        detail_json TEXT,
        error_message TEXT,
        dismissed_at TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_recent ON jobs(dismissed_at, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, lane);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        updated_by TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_email TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_audit_recent ON audit_log(created_at DESC);
    `,
  },
  {
    version: 2,
    name: 'v12_exact_staging_financials_and_editable_fields',
    sql: `
      ALTER TABLE reservations ADD COLUMN act_ttl INTEGER;
      ALTER TABLE reservations ADD COLUMN lang_source TEXT NOT NULL DEFAULT 'default';
      ALTER TABLE reservations ADD COLUMN received_at TEXT;
      ALTER TABLE reservations ADD COLUMN retired_at TEXT;
      ALTER TABLE reservations ADD COLUMN act_clean REAL;
      ALTER TABLE reservation_stages ADD COLUMN scheduled_at TEXT;
    `,
  },
  {
    version: 3,
    name: 'v13_kb_review_flags_and_faq_templates',
    sql: `
      ALTER TABLE kb_entries ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE kb_entries ADD COLUMN review_note TEXT;
      ALTER TABLE kb_entries ADD COLUMN evidence_status TEXT NOT NULL DEFAULT 'verified';
      ALTER TABLE kb_entries ADD COLUMN record_code TEXT;

      CREATE TABLE IF NOT EXISTS faq_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id INTEGER REFERENCES properties(id) ON DELETE CASCADE,
        faq_key TEXT NOT NULL,
        title TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'en',
        body TEXT NOT NULL,
        needs_review INTEGER NOT NULL DEFAULT 0,
        review_note TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(property_id, faq_key, language)
      );

      CREATE INDEX IF NOT EXISTS idx_faq_prop_lang ON faq_templates(property_id, language, sort_order);
    `,
  },
  {
    version: 4,
    name: 'v13_unified_pricing_reports_reviews_health',
    sql: `
      CREATE TABLE IF NOT EXISTS property_economics (
        property_id INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
        profile TEXT NOT NULL DEFAULT 'Room',
        capacity INTEGER NOT NULL DEFAULT 4,
        base_guests INTEGER NOT NULL DEFAULT 2,
        base_rate_b24 INTEGER NOT NULL DEFAULT 15000,
        proposed_base_rate INTEGER NOT NULL DEFAULT 15000,
        extra_guest_fee INTEGER NOT NULL DEFAULT 0,
        abb_clean_fee INTEGER NOT NULL DEFAULT 0,
        bkg_clean_fee INTEGER NOT NULL DEFAULT 0,
        clean_cost INTEGER NOT NULL DEFAULT 0,
        clean_cost_note TEXT,
        mgmt_fee_pct REAL NOT NULL DEFAULT 0,
        mgmt_fee_note TEXT,
        utilities_per_night INTEGER NOT NULL DEFAULT 0,
        abb_fee_pct REAL NOT NULL DEFAULT 15.5,
        bkg_fee_pct REAL NOT NULL DEFAULT 14.3,
        floor_40 INTEGER NOT NULL DEFAULT 5000,
        floor_50 INTEGER NOT NULL DEFAULT 6500,
        soft_ceiling INTEGER NOT NULL DEFAULT 80000,
        period_sensitivity REAL NOT NULL DEFAULT 1.0,
        fixed_monthly_cost INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS competitors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        slot INTEGER NOT NULL,
        name TEXT NOT NULL,
        airbnb_url TEXT,
        booking_url TEXT,
        rationale TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        UNIQUE(property_id, slot)
      );

      CREATE TABLE IF NOT EXISTS daily_rates (
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        stay_date TEXT NOT NULL,
        period_name TEXT,
        b24_price INTEGER,
        rooms_avail INTEGER,
        b24_fetched_at TEXT,
        base_x_index INTEGER,
        comp_median INTEGER,
        comp_p25 INTEGER,
        comp_p75 INTEGER,
        comp_count INTEGER DEFAULT 0,
        comp_checked_at TEXT,
        auto_price INTEGER,
        ai_price INTEGER,
        ai_comment TEXT,
        ai_source TEXT,
        final_price INTEGER,
        decision_status TEXT NOT NULL DEFAULT 'pending',
        decision_updated_at TEXT,
        decision_by TEXT,
        decision_note TEXT,
        explanation TEXT,
        PRIMARY KEY (property_id, stay_date)
      );

      CREATE INDEX IF NOT EXISTS idx_daily_rates_date ON daily_rates(stay_date);
      CREATE INDEX IF NOT EXISTS idx_daily_rates_status ON daily_rates(decision_status, stay_date);

      CREATE TABLE IF NOT EXISTS comp_quotes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        slot INTEGER NOT NULL,
        stay_date TEXT NOT NULL,
        night_rate INTEGER,
        cleaning_fee INTEGER,
        stay_total INTEGER,
        method TEXT,
        checked_at TEXT,
        min_nights INTEGER,
        UNIQUE(property_id, slot, stay_date)
      );

      CREATE INDEX IF NOT EXISTS idx_comp_quotes_lookup ON comp_quotes(property_id, stay_date);

      CREATE TABLE IF NOT EXISTS price_decision_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        action TEXT NOT NULL,
        price_jpy INTEGER,
        prev_price_jpy INTEGER,
        mode TEXT NOT NULL DEFAULT 'safe_preview',
        status TEXT NOT NULL DEFAULT 'completed',
        actor_email TEXT NOT NULL,
        error_detail TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS tax_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jurisdiction TEXT NOT NULL,
        scope_region TEXT NOT NULL DEFAULT 'ALL',
        tier_label TEXT NOT NULL,
        min_nightly_jpy INTEGER NOT NULL DEFAULT 0,
        max_nightly_jpy INTEGER,
        tax_per_person_night INTEGER NOT NULL DEFAULT 0,
        effective_from TEXT NOT NULL DEFAULT '2026-04-01',
        active INTEGER NOT NULL DEFAULT 1,
        note TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        ota TEXT NOT NULL,
        external_review_id TEXT NOT NULL UNIQUE,
        reservation_no TEXT,
        beds24_ref TEXT,
        review_date TEXT NOT NULL,
        language TEXT,
        reviewer_name TEXT,
        reviewer_country TEXT,
        overall_score REAL,
        score_scale REAL NOT NULL DEFAULT 5,
        comments TEXT,
        positive_text TEXT,
        negative_text TEXT,
        cleanliness REAL,
        location REAL,
        value_score REAL,
        accuracy REAL,
        host_reply TEXT,
        reply_date TEXT,
        draft_reply TEXT,
        reply_status TEXT NOT NULL DEFAULT 'needs_reply',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_reviews_prop_date ON reviews(property_id, review_date DESC);
      CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(reply_status);

      CREATE TABLE IF NOT EXISTS review_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        ota TEXT,
        category TEXT NOT NULL DEFAULT 'Maintenance',
        title TEXT NOT NULL,
        detail TEXT,
        source_quote TEXT,
        assignee TEXT NOT NULL DEFAULT 'Owner',
        due_date TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        pushed_kb_id INTEGER REFERENCES kb_entries(id),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_review_actions_prop ON review_actions(property_id, status);

      CREATE TABLE IF NOT EXISTS pipeline_health (
        pipeline_key TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        last_run_at TEXT,
        last_success_at TEXT,
        records_processed INTEGER NOT NULL DEFAULT 0,
        error_summary TEXT,
        error_details_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    version: 5,
    name: 'structured_property_specs_and_archive_dining',
    sql: `
      ALTER TABLE properties ADD COLUMN specs_json TEXT NOT NULL DEFAULT '{}';
      UPDATE kb_entries SET status = 'archived', needs_review = 0 WHERE category = 'dining';
    `,
  },
  {
    version: 6,
    name: 'review_source_citations_and_resolve_specs_conflicts',
    sql: `
      -- 1. Archive resolved/superseded bathroom & hot-tub conflicts (now governed by Unit Specs; no hot tub on ABB/BKG)
      UPDATE kb_entries
      SET status = 'archived', needs_review = 0
      WHERE category = 'conflict'
        AND (
          question LIKE 'Bathroom count (3.5 vs 3)%'
          OR question LIKE 'Bathroom label (2 baths vs 1 bath + 2 toilets)%'
        );

      -- 2. Tokinoma: cite exact Google Drive PDF & line numbers for ¥5,000/30min late checkout
      UPDATE kb_entries
      SET answer_en = '• Source: Tokinoma House Guide PDF (Google Drive) — "Check-in / Check-out", lines 149–154.\n• Text states ¥5,000 per 30 min after 10:00 (not in Stage Templates or Quick FAQs). Confirm whether to keep or remove from the PDF.',
          source_ref = 'https://drive.google.com/file/d/1gJcEvqm_cOI1VTfExSgVnZtALqe4Cytp'
      WHERE category = 'conflict' AND question = 'Late check-out fee policy';

      -- 3. PIER6 (101, 103, 202, 203): cite exact Google Drive PDF, Booking.com & Airbnb listing URLs
      UPDATE kb_entries
      SET answer_en = '• Source A: Airbnb PIER6 listing (rooms/1430823564096502346) & Booking.com (hotel/jp/pier-6.html) show max 6 guests.\n• Source B: Legacy property notes say 8 guests. Confirm exact beds & max guests in Unit Specs.',
          source_ref = 'https://www.booking.com/hotel/jp/pier-6.html'
      WHERE category = 'conflict' AND question LIKE 'Room % max capacity & OTA bed mapping';

      UPDATE kb_entries
      SET answer_en = '• Source A: PIER6 House Guide PDF (Google Drive, "Quiet Hours", lines 150–153) states 22:00–07:00.\n• Source B: Booking.com PIER6 House Rules (hotel/jp/pier-6.html) states 22:00–08:00 & check-in until 23:00; Airbnb (rooms/1430823564096502346) shows check-in until 00:00.',
          source_ref = 'https://drive.google.com/file/d/1TXOTRPsJCTzNOGvqtfEf3KP_fHA38mSK'
      WHERE category = 'conflict' AND question = 'Quiet hours & latest check-in window';

      UPDATE kb_entries
      SET answer_en = '• Source A (Late fee): PIER6 House Guide PDF (Google Drive, "Check-in / Check-out", modified 2026-08-11) states ¥5,000/30min.\n• Source B (Coin laundry): Google Maps pins for Bond Laundry Hanazono, Midori & Irifune — verify current hours/rates.',
          source_ref = 'https://drive.google.com/file/d/1TXOTRPsJCTzNOGvqtfEf3KP_fHA38mSK'
      WHERE category = 'conflict' AND question = 'Nearby coin laundry & late-checkout fee';

      -- 4. Shirakaba: cite exact Google Drive PDF, Price Engine P_Detail & Booking.com listing
      UPDATE kb_entries
      SET answer_en = '• Source A: Price Engine sheet (P_Detail tab) lists 12 guests (5 doubles + 2 singles).\n• Source B: Booking.com (hotel/jp/shirakaba-otaru.en-gb.html) & Shirakaba Google Doc KB list 10 guests (4 doubles + 2 singles). Update Unit Specs once verified.',
          source_ref = 'https://www.booking.com/hotel/jp/shirakaba-otaru.en-gb.html'
      WHERE category = 'conflict' AND question = 'Capacity & bed count conflict (10 vs 12)';

      UPDATE kb_entries
      SET answer_en = '• Source: Booking.com Shirakaba listing (hotel/jp/shirakaba-otaru.en-gb.html — Facilities / Luggage section) displays on-site luggage storage.\n• Operations uses JR Otaru Station lockers; confirm whether to remove this claim on Booking.com.',
          source_ref = 'https://www.booking.com/hotel/jp/shirakaba-otaru.en-gb.html'
      WHERE category = 'conflict' AND question = 'On-site luggage storage claim on Booking';

      UPDATE kb_entries
      SET answer_en = '• Source A (Late fee): Shirakaba House Guide PDF (Google Drive, "Check-in / Check-out & Security", lines 119–130) states ¥5,000/30min late checkout & ¥10,000 unreturned key.\n• Source B (Licence): Booking.com (hotel/jp/shirakaba-otaru.en-gb.html) shows M010045794 vs internal record 樽衛指令第92号.',
          source_ref = 'https://drive.google.com/file/d/1-zsWAOrjH4yYHbg-SORY8QncmD004WrS'
      WHERE category = 'conflict' AND question = 'Licence number & Late check-out fee';

      -- 5. L'Arc (201, 202, 203, 303): cite exact Airbnb & Booking.com room URLs
      UPDATE kb_entries
      SET answer_en = '• Source A: Airbnb L''Arc umbrella listing (rooms/1624372681638373033 — House Rules) shows check-in 15:00–01:00.\n• Source B: Booking.com (hotel/jp/raruku203.en-gb.html — House Rules) shows 15:00–23:30. Dryer status is unconfirmed on both listings.',
          source_ref = 'https://www.booking.com/hotel/jp/raruku203.en-gb.html'
      WHERE category = 'conflict' AND question = 'Check-in window mismatch (01:00 vs 23:30) & dryer status';

      UPDATE kb_entries
      SET answer_en = '• Source: Airbnb L''Arc room details (rooms/1624372681638373033) labels unit as "1 bedroom", while floor photos show a wide opening/partition instead of a closed door.',
          source_ref = 'https://www.airbnb.com/rooms/1624372681638373033'
      WHERE category = 'conflict' AND question = 'Sleeping-zone partition wording';

      UPDATE kb_entries
      SET answer_en = '• Source: Booking.com L''Arc listing (hotel/jp/raruku203.en-gb.html — Room type 1546078904) names Room 202 "Quadruple Room" yet allows 6 adults; floor plan shows continuous open space.',
          source_ref = 'https://www.booking.com/hotel/jp/raruku203.en-gb.html'
      WHERE category = 'conflict' AND question = 'Booking "Quadruple Room" naming vs 6-adult display';

      -- 6. Lilac & Lavender: exact Airbnb & Booking.com listing URLs (bath count moved to Unit Specs)
      UPDATE kb_entries
      SET answer_en = '• Source A: Booking.com Lilac guest review & host response (hotel/jp/lilac-zha-huang-shi.en-gb.html) — Vellfire guest struggled with narrow turning approach.\n• Source B: Airbnb Lilac listing (rooms/1624421335679502776) opening copy says 12 min drive vs detail 7/9/14 min.',
          source_ref = 'https://www.booking.com/hotel/jp/lilac-zha-huang-shi.en-gb.html'
      WHERE category = 'conflict' AND question = 'Large-van parking disclosure & drive-time copy';

      UPDATE kb_entries
      SET question = 'Misleading "8 min walk to Susukino" map photo',
          review_note = 'Replace misleading walk-time image on Airbnb (bath/toilet counts are now tracked in Unit Specs).',
          answer_en = '• Source: Airbnb Lavender listing (rooms/1438712976331240877 — Floor Plan photo) leads with a map claiming "8 min walk to Susukino".\n• Note: Exact bathroom/toilet counts are now governed by Unit Specs.',
          source_ref = 'https://www.airbnb.com.au/rooms/1438712976331240877'
      WHERE category = 'conflict' AND question = 'Airbnb bathroom label (2.5 baths) & map image';

      UPDATE kb_entries
      SET answer_en = '• Source A: Booking.com Lavender House Rules (hotel/jp/lavender-zha-huang-shi.en-gb.html) states children >1 yr welcome with no cots.\n• Source B: Past guest review missed the drum washer-dryer drying cycle.',
          source_ref = 'https://www.booking.com/hotel/jp/lavender-zha-huang-shi.en-gb.html'
      WHERE category = 'conflict' AND question = 'Child policy (>1 yr on Booking) & dryer guide';

      -- 7. Odori (501, 601): exact Airbnb & Booking.com URLs
      UPDATE kb_entries
      SET answer_en = '• Source A: Airbnb Odori room details (rooms/1624977361949597751) lists 60 m².\n• Source B: Booking.com (hotel/jp/odori-maximum-6-people.en-gb.html) lists 592 ft² (~55 m²); dryer presence unconfirmed.',
          source_ref = 'https://www.airbnb.com/rooms/1624977361949597751'
      WHERE category = 'conflict' AND question = 'Floor area (60 m² vs 55 m²) & dryer status';

      UPDATE kb_entries
      SET answer_en = '• Source: June guest review on Odori 501 (Airbnb rooms/1624977361949597751 / STR M_Inbox) reported intermittent hot water; aging part was replaced. Confirm zero recurrence.',
          source_ref = 'https://www.airbnb.com/rooms/1624977361949597751'
      WHERE category = 'conflict' AND question = 'Hot-water stability follow-up';

      UPDATE kb_entries
      SET answer_en = '• Source A: Airbnb Odori 601 listing text (rooms/1624977361949597751) says gas stovetop, while 601 photos show a flat 2-zone IH cooktop.\n• Source B: Two guest reviews mention only 1 AC unit leaving another room warm.',
          source_ref = 'https://www.airbnb.com/rooms/1624977361949597751'
      WHERE category = 'conflict' AND question = 'Stovetop conflict (gas text vs IH photos) & AC coverage';
    `,
  },
  {
    version: 7,
    name: 'cleanup_orphaned_zh_tw_id_branches',
    sql: `
      -- Remove leftover zh-TW ID_Chk / ID_Remind property overrides where en & zh-CN were already reverted to Global
      DELETE FROM templates
      WHERE scope = 'property'
        AND template_key IN ('ID_Chk', 'ID_Remind')
        AND language = 'zh-TW'
        AND property_id IN (SELECT id FROM properties WHERE code IN ('TOKINOMA', 'PIER6-101', 'PIER6-103'));
    `,
  },
  {
    version: 8,
    name: 'audit_review_queue_published_only_v1',
    sql: `
      -- Archive all 22 review cards sourced from outdated STR Property KB sheets or unverified scraped IDs
      UPDATE kb_entries
      SET status = 'archived', needs_review = 0, updated_at = datetime('now')
      WHERE status = 'active'
        AND needs_review = 1
        AND (
          question LIKE 'Room % max capacity & OTA bed mapping'
          OR question = 'Check-in window mismatch (01:00 vs 23:30) & dryer status'
          OR question = 'Sleeping-zone partition wording'
          OR question = 'Booking "Quadruple Room" naming vs 6-adult display'
          OR question = 'Misleading "8 min walk to Susukino" map photo'
          OR question = 'Child policy (>1 yr on Booking) & dryer guide'
          OR question = 'Large-van parking disclosure & drive-time copy'
          OR question = 'Floor area (60 m² vs 55 m²) & dryer status'
          OR question = 'Hot-water stability follow-up'
          OR question = 'Stovetop conflict (gas text vs IH photos) & AC coverage'
          OR question = 'Capacity & bed count conflict (10 vs 12)'
          OR question = 'On-site luggage storage claim on Booking'
        );

      -- Rewrite the 9 verified published-source review cards with explicit, directly identifiable sources (no vague Source A/B)
      UPDATE kb_entries
      SET answer_en = '• Google Drive — PIER6 House Guide PDF (Section "Quiet Hours", lines 150–153): Quiet hours 22:00–07:00.\n• Booking.com — Live PIER 6 listing (https://www.booking.com/hotel/jp/pier-6.en-gb.html → House Rules): Quiet hours 22:00–08:00; Check-in 15:00–23:30.',
          source_ref = 'https://www.booking.com/hotel/jp/pier-6.en-gb.html',
          updated_at = datetime('now')
      WHERE status = 'active'
        AND needs_review = 1
        AND question = 'Quiet hours & latest check-in window';

      UPDATE kb_entries
      SET question = 'Late check-out fee (¥5,000 / 30 min)',
          review_note = 'Confirm whether to keep or remove the ¥5,000/30 min late check-out fee in the PIER6 House Guide PDF.',
          answer_en = '• Google Drive — PIER6 House Guide PDF (file 1TXOTRPsJCTzNOGvqtfEf3KP_fHA38mSK, Section "Check-in / Check-out"): States ¥5,000 per 30 minutes for late check-out.',
          source_ref = 'https://drive.google.com/file/d/1TXOTRPsJCTzNOGvqtfEf3KP_fHA38mSK',
          updated_at = datetime('now')
      WHERE status = 'active'
        AND needs_review = 1
        AND question = 'Nearby coin laundry & late-checkout fee';

      UPDATE kb_entries
      SET answer_en = '• Google Drive — Shirakaba House Guide PDF (file 1-zsWAOrjH4yYHbg-SORY8QncmD004WrS, Section "Check-in / Check-out & Security", lines 119–130): States ¥5,000/30 min late check-out & ¥10,000 unreturned key.\n• Booking.com — Live Shirakaba listing (https://www.booking.com/hotel/jp/shirakaba-otaru.en-gb.html): Displays registration number M010045794.',
          source_ref = 'https://drive.google.com/file/d/1-zsWAOrjH4yYHbg-SORY8QncmD004WrS',
          updated_at = datetime('now')
      WHERE status = 'active'
        AND needs_review = 1
        AND question = 'Licence number & Late check-out fee';
    `,
  },
  {
    version: 9,
    name: 'delete_all_seeded_property_faqs_v1',
    sql: `
      -- Remove all legacy auto-seeded property FAQs while preserving all Global FAQs (property_id IS NULL)
      DELETE FROM faq_templates WHERE property_id IS NOT NULL;
    `,
  },
  {
    version: 10,
    name: 'price_v2_comp_availability_and_missing_comps',
    sql: `
      CREATE TABLE IF NOT EXISTS comp_availability (
        property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        slot INTEGER NOT NULL,
        stay_date TEXT NOT NULL,
        available INTEGER NOT NULL DEFAULT 1,
        checked_at TEXT,
        PRIMARY KEY (property_id, slot, stay_date)
      );

      CREATE INDEX IF NOT EXISTS idx_comp_avail_lookup ON comp_availability(property_id, stay_date);

      -- Seed Odori 501 / 601 competitors from Price Engine V1.2 Competitors tab
      INSERT OR IGNORE INTO competitors (property_id, slot, name, airbnb_url, rationale, active)
      SELECT p.id, v.slot, v.name, v.url, v.rationale, 1
      FROM properties p
      JOIN (
        SELECT 1 AS slot, 'Odori Comp 1 [2BR / 6g]' AS name, 'https://www.airbnb.jp/rooms/1748447650036105341' AS url, 'Similar 2BR apartment benchmark (Price Engine V1.2)' AS rationale
        UNION ALL SELECT 2, 'Odori Comp 2 [2BR / 6g]', 'https://www.airbnb.jp/rooms/1272676921945218725', 'Similar 2BR apartment benchmark (Price Engine V1.2)'
        UNION ALL SELECT 3, 'Odori Comp 3 [2BR / 6g]', 'https://www.airbnb.jp/rooms/1382461147484335396', 'Similar 2BR apartment benchmark (Price Engine V1.2)'
        UNION ALL SELECT 4, 'Odori Comp 4 [2BR / 6g]', 'https://www.airbnb.jp/rooms/1356962836347855612', 'Similar 2BR apartment benchmark (Price Engine V1.2)'
      ) v
      WHERE p.code IN ('ODORI501', 'ODORI601');

      -- Seed PIER6-103 competitors from Price Engine V1.2 D_Comps tab
      INSERT OR IGNORE INTO competitors (property_id, slot, name, airbnb_url, rationale, active)
      SELECT p.id, v.slot, v.name, v.url, v.rationale, 1
      FROM properties p
      JOIN (
        SELECT 1 AS slot, 'Sushidori [1L / 3g]' AS name, 'https://www.airbnb.com/rooms/1741182212245782353' AS url, 'Selected benchmark (Price Engine V1.2 D_Comps)' AS rationale
        UNION ALL SELECT 2, 'Julia [1LDK / 3g]', 'https://www.airbnb.com/rooms/1349795981674186793', 'Selected benchmark (Price Engine V1.2 D_Comps)'
        UNION ALL SELECT 3, 'AMS [1LDK / 3g]', 'https://www.airbnb.com/rooms/1265983300759798432', 'Selected benchmark (Price Engine V1.2 D_Comps)'
      ) v
      WHERE p.code = 'PIER6-103';

      -- Seed PIER6-101 / 202 / 203 competitors from Price Engine V1.2 D_Comps tab
      INSERT OR IGNORE INTO competitors (property_id, slot, name, airbnb_url, rationale, active)
      SELECT p.id, v.slot, v.name, v.url, v.rationale, 1
      FROM properties p
      JOIN (
        SELECT 1 AS slot, 'Glisten [2LDK / 8g]' AS name, 'https://www.airbnb.com/rooms/42006185' AS url, 'Selected benchmark (Price Engine V1.2 D_Comps)' AS rationale
        UNION ALL SELECT 2, 'Satorie [2LDK / 6g]', 'https://www.airbnb.com/rooms/1045533744146638729', 'Selected benchmark max 6g (Price Engine V1.2 D_Comps)'
        UNION ALL SELECT 3, 'Kaihourou [2LDK / 6g]', 'https://www.airbnb.com/rooms/922148672629463395', 'Selected benchmark max 6g (Price Engine V1.2 D_Comps)'
        UNION ALL SELECT 4, 'Alphabed [2L / 6g]', 'https://www.airbnb.com/rooms/49840040', 'Selected benchmark max 6g (Price Engine V1.2 D_Comps)'
      ) v
      WHERE p.code IN ('PIER6-101', 'PIER6-202', 'PIER6-203');
    `,
  },
  {
    version: 11,
    name: 'reservations_cancelled_at_for_exact_pickup_72h',
    sql: `
      ALTER TABLE reservations ADD COLUMN cancelled_at TEXT;
      UPDATE reservations
      SET cancelled_at = modified_at
      WHERE status = 'cancelled' AND cancelled_at IS NULL;
    `,
  },
  {
    version: 12,
    name: 'reviews_full_subscores',
    sql: `
      ALTER TABLE reviews ADD COLUMN checkin_score REAL;
      ALTER TABLE reviews ADD COLUMN communication_score REAL;
      ALTER TABLE reviews ADD COLUMN comfort_score REAL;
      ALTER TABLE reviews ADD COLUMN facilities_score REAL;
      ALTER TABLE reviews ADD COLUMN staff_score REAL;
    `,
  },
  {
    version: 13,
    name: 'home_feed_items',
    sql: `
      CREATE TABLE IF NOT EXISTS home_feed_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL CHECK (event_type IN ('new_reservation', 'cancelled_reservation', 'cleaning_updated')),
        dedup_key TEXT UNIQUE,
        property_id INTEGER REFERENCES properties(id),
        reservation_id INTEGER REFERENCES reservations(id),
        target_month TEXT,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
        event_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        done_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_home_feed_status_at ON home_feed_items(status, event_at DESC, id DESC);
    `,
  },
  {
    version: 14,
    name: 'update_mirror_spreadsheet_id_v15',
    sql: `
      INSERT INTO settings (key, value_json, updated_at)
      VALUES ('sheet_mirror_spreadsheet_id', '"1D64F9-JiSecPqgdzoZ21ZVsb5YS9RxXUorQ7uAdUDjQ"', datetime('now'))
      ON CONFLICT(key) DO UPDATE SET
        value_json = '"1D64F9-JiSecPqgdzoZ21ZVsb5YS9RxXUorQ7uAdUDjQ"',
        updated_at = datetime('now');
    `,
  },
  {
    version: 15,
    name: 'reservations_act_note',
    sql: `
      ALTER TABLE reservations ADD COLUMN act_note TEXT;
    `,
  },
  {
    version: 16,
    name: 'sync_odori_comp_names_from_price_engine_v12',
    sql: `
      UPDATE competitors
      SET name = 'Museum [2BR / 6g]'
      WHERE airbnb_url LIKE '%/1748447650036105341%';

      UPDATE competitors
      SET name = 'V201 [6g]'
      WHERE airbnb_url LIKE '%/1272676921945218725%';

      UPDATE competitors
      SET name = 'V301 [6g]'
      WHERE airbnb_url LIKE '%/1382461147484335396%';

      UPDATE competitors
      SET name = 'V401 [7g]'
      WHERE airbnb_url LIKE '%/1356962836347855612%';
    `,
  },
  {
    version: 17,
    name: 'backfill_owner_verified_kb_facts',
    sql: `
      -- 1. Shirakaba: verified from owner's own sent replies (washer only / no clothes dryer; 1F bedroom extra dining stools)
      UPDATE properties
      SET specs_json = replace(specs_json, '"laundry":"NA"', '"laundry":"Washer only"'),
          updated_at = datetime('now')
      WHERE code = 'SHIRAKABA' AND specs_json LIKE '%"laundry":"NA"%';

      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'amenities',
             'Clothes Dryer & Dining Seating (Verified)',
             '• Washing machine is provided, but there is NO clothes dryer at Shirakaba.\n• Extra dining stools are stored in the 1F bedroom and can be placed at both ends of the dining table and between chairs (seats ~8 guests comfortably).',
             '• 洗濯機はございますが、衣類乾燥機はございません。\n• 1階寝室に予備のスツールをご用意しており、ダイニングテーブルの両端や椅子の間に追加して約8名様までお座りいただけます。',
             'active', 'manual', 'owner_sent_replies_2026', 'verified', 'migration-v17', datetime('now')
      FROM properties p
      WHERE p.code = 'SHIRAKABA'
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Clothes Dryer & Dining Seating (Verified)'
        );

      -- 2. PIER6 (101/103/202/203): verified parking details & nearby 24h coin laundries
      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'parking',
             'Guest Parking Spaces & Nearby Public Lots (Verified)',
             '• Two free guest parking spaces are available directly in front of the PIER6 building on a first-come, first-served basis (no reservation needed).\n• If both spaces are taken, there is a paid public parking lot within 200 metres costing approximately ¥600 / 12h or ¥700 / 24h (rates subject to operator change).',
             '• 建物前に宿泊者様用の無料駐車スペースが2台分ございます（先着順・予約不要）。\n• 満車の場合は、建物から200m以内に有料駐車場がございます（目安：12時間 約600円／24時間 約700円、料金は変更となる場合があります）。',
             'active', 'manual', 'owner_sent_replies_2026', 'verified', 'migration-v17', datetime('now')
      FROM properties p
      WHERE p.code IN ('PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203')
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Guest Parking Spaces & Nearby Public Lots (Verified)'
        );

      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'amenities',
             'Laundry & Coin Laundry Nearby (Verified)',
             '• There is no washing machine or dryer inside the PIER6 apartment.\n• Several 24-hour self-service coin laundries with both washing and drying machines are located nearby.',
             '• 室内に洗濯機・乾燥機はございません。\n• 近隣に洗濯・乾燥機を備えた24時間営業のコインランドリーが複数ございます。',
             'active', 'manual', 'owner_sent_replies_2026', 'verified', 'migration-v17', datetime('now')
      FROM properties p
      WHERE p.code IN ('PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203')
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Laundry & Coin Laundry Nearby (Verified)'
        );

      -- 3. Tokinoma: verified winter parking, snow removal, auto detergent, ski bus/taxi, and pre-checkin deliveries
      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'parking',
             'Winter Parking Capacity & Snow Removal (Verified)',
             '• From December to March, snow is ploughed and banked to one side, so the driveway comfortably fits 2 cars (larger in warmer months).\n• Regular snow removal service is provided in winter (exact clearing dates/times vary with snowfall).\n• Snow shovels and clearing tools are kept near the entrance for guest use during sudden or heavy snowfall.',
             '• 冬季（12月〜3月頃）は除雪・排雪の雪山のため、敷地内駐車は2台が快適にご利用いただける目安です（夏季はより広く利用可能）。\n• 冬季は定期的に除雪サービスを行っておりますが、正確な日時は降雪状況により変動します。\n• 玄関付近にスコップ等の除雪用具をご用意しておりますので、急な降雪時はご自由にお使いいただけます。',
             'active', 'manual', 'owner_sent_replies_2026', 'verified', 'migration-v17', datetime('now')
      FROM properties p
      WHERE p.code = 'TOKINOMA'
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Winter Parking Capacity & Snow Removal (Verified)'
        );

      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'transit',
             'Ski Resort Shuttle Bus, Taxi, Laundry & Pre-Check-in Deliveries (Verified)',
             '• Ski resort access: Bus stop is ~10 min walk with regular buses to the gondola station, or ~5 min by taxi.\n• Washing machine has built-in laundry detergent that dispenses automatically.\n• No on-site staff, so we cannot receive or store luggage, snowboards, or parcels before check-in.',
             '• スキー場アクセス：ゴンドラ駅行きの定期バス停まで徒歩約10分、タクシーで約5分です。\n• 洗濯機は洗剤自動投入機能付きです。\n• 現地常駐スタッフがいないため、チェックイン前のお荷物・スノーボード・宅配便の受け取り・お預かりには対応しておりません。',
             'active', 'manual', 'owner_sent_replies_2026', 'verified', 'migration-v17', datetime('now')
      FROM properties p
      WHERE p.code = 'TOKINOMA'
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Ski Resort Shuttle Bus, Taxi, Laundry & Pre-Check-in Deliveries (Verified)'
        );
    `,
  },
  {
    version: 18,
    name: 'fill_live_booking_verified_specs_tokinoma_shirakaba_pier6',
    sql: `
      -- Fill verified live Booking.com specs for Tokinoma, Shirakaba, PIER6-101/103/202/203 (2026-12-07 audit)
      UPDATE properties
      SET specs_json = replace(
            replace(
              replace(specs_json, '"permitNo":"NA"', '"permitNo":"上富生第53-35号指令"'),
              '"barrierFree":"NA"', '"barrierFree":"Yes"'
            ),
            '"kitchen":"Full"', '"kitchen":"Full (IH)"'
          ),
          updated_at = datetime('now')
      WHERE code = 'TOKINOMA' AND specs_json LIKE '{%';

      UPDATE properties
      SET specs_json = '{"unitType":"House","floors":2,"unitFloor":"NA","access":"Ground","areaSqm":90,"maxGuests":12,"permitNo":"樽衛指令第92号","bedrooms":[{"name":"BR1","floor":"NA","doubles":2,"singles":0,"sofaBeds":0,"bunkBeds":0,"note":"Verify floor"},{"name":"BR2","floor":"NA","doubles":3,"singles":0,"sofaBeds":0,"bunkBeds":0,"note":"Verify 2 vs 3 doubles"},{"name":"BR3","floor":"NA","doubles":0,"singles":2,"sofaBeds":0,"bunkBeds":0,"note":"Verify floor"}],"toilets":[{"label":"Toilet 1","floor":"NA","washlet":"Yes"},{"label":"Toilet 2","floor":"NA","washlet":"Yes"}],"baths":[{"label":"Bath 1","floor":"NA","type":"Tub + Shower","barrierFree":"NA"},{"label":"Shower 1","floor":"NA","type":"Shower only","barrierFree":"NA"}],"kitchen":"Full","laundry":"Washer only","ac":"Yes","heating":"Yes","tvCount":1,"parkingSpaces":"0 (paid nearby)","skiStorage":"No","barrierFree":"NA","smoking":"No","pets":"No","babyCot":"On request","towels":"1 bath + 1 face / guest","condiments":"No"}',
          updated_at = datetime('now')
      WHERE code = 'SHIRAKABA' AND (specs_json IS NULL OR trim(specs_json) = '' OR trim(specs_json) = '{}');

      UPDATE properties
      SET specs_json = replace(specs_json, '"permitNo":"NA"', '"permitNo":"衛指令第４０号"'),
          updated_at = datetime('now')
      WHERE code IN ('PIER6-101', 'PIER6-103') AND specs_json LIKE '%"permitNo":"NA"%';

      UPDATE properties
      SET specs_json = '{"unitType":"Suite","floors":2,"unitFloor":"2F","access":"Stairs","areaSqm":56,"maxGuests":8,"permitNo":"衛指令第４０号","bedrooms":[{"name":"BR1","floor":"2F","doubles":2,"singles":0,"sofaBeds":0,"bunkBeds":1,"note":""},{"name":"BR2","floor":"2F","doubles":1,"singles":0,"sofaBeds":0,"bunkBeds":0,"note":""}],"toilets":[{"label":"Toilet 1","floor":"2F","washlet":"Yes"},{"label":"Toilet 2","floor":"2F","washlet":"Yes"}],"baths":[{"label":"Bath 1","floor":"2F","type":"Tub + Shower","barrierFree":"No"},{"label":"Bath 2","floor":"2F","type":"Tub + Shower","barrierFree":"No"}],"kitchen":"Kitchenette","laundry":"None","ac":"Yes","heating":"Yes","tvCount":1,"parkingSpaces":"2 (shared first-come)","skiStorage":"No","barrierFree":"No","smoking":"No","pets":"No","babyCot":"No","towels":"1 bath + 1 face / guest","condiments":"No"}',
          updated_at = datetime('now')
      WHERE code = 'PIER6-202' AND specs_json LIKE '%"bedrooms":[]%';

      UPDATE properties
      SET specs_json = '{"unitType":"Suite","floors":2,"unitFloor":"2F","access":"Stairs","areaSqm":38,"maxGuests":6,"permitNo":"衛指令第４０号","bedrooms":[{"name":"BR1","floor":"2F","doubles":2,"singles":0,"sofaBeds":0,"bunkBeds":1,"note":""}],"toilets":[{"label":"Toilet 1","floor":"2F","washlet":"Yes"}],"baths":[{"label":"Bath 1","floor":"2F","type":"Shower only","barrierFree":"No"}],"kitchen":"Kitchenette","laundry":"None","ac":"Yes","heating":"Yes","tvCount":1,"parkingSpaces":"2 (shared first-come)","skiStorage":"No","barrierFree":"No","smoking":"No","pets":"No","babyCot":"No","towels":"1 bath + 1 face / guest","condiments":"No"}',
          updated_at = datetime('now')
      WHERE code = 'PIER6-203' AND specs_json LIKE '%"bedrooms":[]%';

      -- Add verified appliance & policy details from live Booking.com listings
      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'amenities',
             'Full Kitchen Appliances & Permit (Booking.com Verified)',
             '• Full kitchen includes stovetop, refrigerator, microwave, toaster, coffee machine, and electric kettle (no rice cooker, oven, or dishwasher listed).\n• Heating and cooling air-conditioning in every bedroom and living area.\n• Washing machine, drying rack, and iron provided (no clothes dryer).\n• Quiet hours: 22:00–08:00. Licence: 樽衛指令第92号.',
             '• フルキッチン完備（コンロ・冷蔵庫・電子レンジ・トースター・コーヒーメーカー・電気ケトル。炊飯器・オーブン・食洗機なし）。\n• 各寝室・リビングに冷暖房エアコン完備。\n• 洗濯機・物干しラック・アイロンあり（衣類乾燥機なし）。\n• 静粛時間：22:00〜08:00。許可番号：樽衛指令第92号。',
             'active', 'manual', 'https://www.booking.com/hotel/jp/shirakaba-otaru.en-gb.html', 'verified', 'migration-v18', datetime('now')
      FROM properties p
      WHERE p.code = 'SHIRAKABA'
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Full Kitchen Appliances & Permit (Booking.com Verified)'
        );

      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'amenities',
             'Kitchenette Appliances, Climate & Permit (Booking.com Verified)',
             '• Kitchenette only: refrigerator, microwave, electric kettle, and dining table (NO stovetop, oven, toaster, or rice cooker).\n• Air conditioning, winter heating, and free high-speed Wi-Fi in all units.\n• Quiet hours: 22:00–07:00. Check-in 15:00–23:30 / Check-out until 10:00. Licence: 衛指令第４０号.',
             '• 簡易キッチン（冷蔵庫・電子レンジ・電気ケトル・ダイニングテーブルのみ。コンロ・オーブン・トースター・炊飯器なし）。\n• 全室エアコン・冬季暖房・無料高速Wi-Fi完備。\n• 静粛時間：22:00〜07:00。チェックイン15:00〜23:30／チェックアウト10:00まで。許可番号：衛指令第４０号。',
             'active', 'manual', 'https://www.booking.com/hotel/jp/pier-6.en-gb.html', 'verified', 'migration-v18', datetime('now')
      FROM properties p
      WHERE p.code IN ('PIER6-101', 'PIER6-103', 'PIER6-202', 'PIER6-203')
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Kitchenette Appliances, Climate & Permit (Booking.com Verified)'
        );

      INSERT INTO kb_entries (scope, region, property_id, category, question, answer_en, answer_ja, status, source_type, source_ref, evidence_status, updated_by, updated_at)
      SELECT 'property', p.region, p.id, 'amenities',
             'Full Kitchen Appliances, Barrier-Free Bath & Permit (Booking.com Verified)',
             '• Full kitchen with island counter, induction cooktop, full-size fridge, microwave, rice cooker, toaster oven, coffee maker, kettle, full cookware, and children''s tableware (no seasonings/oil).\n• 1F barrier-free bathing area (bathtub + separate shower) + 2 ground-floor bedrooms + 3 modern washlet toilets.\n• Washer-dryer combo with built-in automatic detergent + drying rack.\n• Quiet hours: 22:00–07:00. Licence: 上富生第53-35号指令.',
             '• アイランドキッチン完備（IHコンロ・大型冷蔵庫・電子レンジ・炊飯器・トースターオーブン・コーヒーメーカー・電気ケトル・調理器具・子ども用食器。調味料・油なし）。\n• 1階バリアフリー浴室（浴槽＋独立シャワールーム）・1階寝室2室・最新ウォシュレット付きトイレ3室。\n• 洗剤自動投入付き洗濯乾燥機・物干しラック完備。\n• 静粛時間：22:00〜07:00。許可番号：上富生第53-35号指令。',
             'active', 'manual', 'https://www.booking.com/hotel/jp/tokinoma.en-gb.html', 'verified', 'migration-v18', datetime('now')
      FROM properties p
      WHERE p.code = 'TOKINOMA'
        AND NOT EXISTS (
          SELECT 1 FROM kb_entries k WHERE k.property_id = p.id AND k.question = 'Full Kitchen Appliances, Barrier-Free Bath & Permit (Booking.com Verified)'
        );
    `,
  },
  {
    version: 19,
    name: 'fix_otaru_actual_clean_costs',
    sql: `
      -- Correct the 5 Otaru units' property_economics.clean_cost from assumed (guest_fee * 0.845)
      -- to verified actual cleaner invoice costs matching M_Var act_clean:
      -- SHIRAKABA 22000, PIER6-101 12000, PIER6-103 6600, PIER6-202 13000, PIER6-203 10500.
      UPDATE property_economics
      SET clean_cost = 22000,
          clean_cost_note = 'Verified actual cleaner cost',
          updated_by = 'migration-v19',
          updated_at = datetime('now')
      WHERE property_id = (SELECT id FROM properties WHERE code = 'SHIRAKABA');

      UPDATE property_economics
      SET clean_cost = 12000,
          clean_cost_note = 'Verified actual cleaner cost',
          updated_by = 'migration-v19',
          updated_at = datetime('now')
      WHERE property_id = (SELECT id FROM properties WHERE code = 'PIER6-101');

      UPDATE property_economics
      SET clean_cost = 6600,
          clean_cost_note = 'Verified actual cleaner cost',
          updated_by = 'migration-v19',
          updated_at = datetime('now')
      WHERE property_id = (SELECT id FROM properties WHERE code = 'PIER6-103');

      UPDATE property_economics
      SET clean_cost = 13000,
          clean_cost_note = 'Verified actual cleaner cost',
          updated_by = 'migration-v19',
          updated_at = datetime('now')
      WHERE property_id = (SELECT id FROM properties WHERE code = 'PIER6-202');

      UPDATE property_economics
      SET clean_cost = 10500,
          clean_cost_note = 'Verified actual cleaner cost',
          updated_by = 'migration-v19',
          updated_at = datetime('now')
      WHERE property_id = (SELECT id FROM properties WHERE code = 'PIER6-203');

      -- Retroactively fix synced reservations on those 5 Otaru units that still carry the old assumed clean cost
      UPDATE reservations
      SET act_clean = (SELECT e.clean_cost FROM property_economics e WHERE e.property_id = reservations.property_id),
          margin = CASE
            WHEN payout IS NOT NULL THEN ROUND(
              payout
              - (SELECT e.clean_cost FROM property_economics e WHERE e.property_id = reservations.property_id)
              - COALESCE(mgmt_fee, 0)
            )
            ELSE margin
          END
      WHERE (
        (property_id = (SELECT id FROM properties WHERE code = 'SHIRAKABA') AND (act_clean IS NULL OR act_clean = 30251))
        OR (property_id = (SELECT id FROM properties WHERE code = 'PIER6-101') AND (act_clean IS NULL OR act_clean = 18370))
        OR (property_id = (SELECT id FROM properties WHERE code = 'PIER6-103') AND (act_clean IS NULL OR act_clean = 14196))
        OR (property_id = (SELECT id FROM properties WHERE code = 'PIER6-202') AND (act_clean IS NULL OR act_clean = 20365))
        OR (property_id = (SELECT id FROM properties WHERE code = 'PIER6-203') AND (act_clean IS NULL OR act_clean = 17880))
      );
    `,
  },
  {
    version: 20,
    name: 'expand_home_feed_event_types',
    sql: `
      CREATE TABLE home_feed_items_v20 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        dedup_key TEXT UNIQUE,
        property_id INTEGER REFERENCES properties(id),
        reservation_id INTEGER REFERENCES reservations(id),
        target_month TEXT,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
        event_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        done_at TEXT
      );
      INSERT INTO home_feed_items_v20 (id, event_type, dedup_key, property_id, reservation_id, target_month, payload_json, status, event_at, created_at, done_at)
      SELECT id, event_type, dedup_key, property_id, reservation_id, target_month, payload_json, status, event_at, created_at, done_at
      FROM home_feed_items;
      DROP TABLE home_feed_items;
      ALTER TABLE home_feed_items_v20 RENAME TO home_feed_items;
      CREATE INDEX IF NOT EXISTS idx_home_feed_status_at ON home_feed_items(status, event_at DESC, id DESC);
    `,
  },
  {
    version: 21,
    name: 'reservation_email_reminders',
    sql: `
      ALTER TABLE reservations ADD COLUMN reminder_at_jst TEXT;
      ALTER TABLE reservations ADD COLUMN reminder_sent_at TEXT;
      ALTER TABLE reservations ADD COLUMN reminder_error TEXT;
      CREATE INDEX IF NOT EXISTS idx_res_pending_reminders ON reservations(reminder_at_jst)
        WHERE reminder_at_jst IS NOT NULL AND reminder_sent_at IS NULL;
    `,
  },
  {
    version: 22,
    name: 'guest_checkin_v1',
    sql: `
      CREATE TABLE IF NOT EXISTS checkin_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reservation_id INTEGER NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE CASCADE,
        token_version INTEGER NOT NULL DEFAULT 1,
        token_hash TEXT NOT NULL UNIQUE,
        short_code TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_checkin_tokens_hash ON checkin_tokens(token_hash);
      CREATE INDEX IF NOT EXISTS idx_checkin_tokens_short_code ON checkin_tokens(short_code);

      CREATE TABLE IF NOT EXISTS checkin_submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reservation_id INTEGER REFERENCES reservations(id) ON DELETE SET NULL,
        property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
        property_code TEXT NOT NULL,
        property_name TEXT NOT NULL,
        permit_no TEXT NOT NULL DEFAULT '',
        reservation_no TEXT NOT NULL,
        checkin_date TEXT NOT NULL,
        checkout_date TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        is_latest INTEGER NOT NULL DEFAULT 1 CHECK (is_latest IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'verified', 'reopened')),
        locale TEXT NOT NULL DEFAULT 'en',
        reported_guest_count INTEGER NOT NULL DEFAULT 1,
        consent_version TEXT NOT NULL DEFAULT 'v1',
        consent_accepted_at TEXT NOT NULL,
        idempotency_key TEXT UNIQUE,
        submitted_ip_hash TEXT,
        submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
        verified_by TEXT,
        verified_at TEXT,
        cancelled_detected_at TEXT,
        retain_until TEXT NOT NULL,
        purged_at TEXT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_checkin_sub_latest_res
        ON checkin_submissions(reservation_id)
        WHERE is_latest = 1 AND reservation_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_checkin_sub_res ON checkin_submissions(reservation_id, version DESC);
      CREATE INDEX IF NOT EXISTS idx_checkin_sub_retain ON checkin_submissions(retain_until) WHERE purged_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_checkin_sub_cancelled ON checkin_submissions(cancelled_detected_at) WHERE purged_at IS NULL AND cancelled_detected_at IS NOT NULL;

      CREATE TABLE IF NOT EXISTS checkin_guests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        submission_id INTEGER NOT NULL REFERENCES checkin_submissions(id) ON DELETE CASCADE,
        guest_index INTEGER NOT NULL,
        residency TEXT NOT NULL CHECK (residency IN ('jp_resident', 'non_resident')),
        nationality TEXT NOT NULL,
        full_name_enc TEXT NOT NULL,
        address_enc TEXT NOT NULL,
        contact_enc TEXT NOT NULL,
        passport_no_enc TEXT,
        passport_r2_key TEXT,
        passport_mime TEXT,
        passport_size_bytes INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(submission_id, guest_index)
      );

      CREATE INDEX IF NOT EXISTS idx_checkin_guests_sub ON checkin_guests(submission_id);

      CREATE TABLE IF NOT EXISTS checkin_temp_uploads (
        id TEXT PRIMARY KEY,
        reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
        r2_key TEXT NOT NULL UNIQUE,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        committed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_checkin_temp_res_created ON checkin_temp_uploads(reservation_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_checkin_temp_uncommitted ON checkin_temp_uploads(created_at) WHERE committed_at IS NULL;
    `,
  },
  {
    version: 23,
    name: 'checkin_register_partial_index',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_checkin_sub_register
        ON checkin_submissions(checkin_date DESC, id DESC)
        WHERE is_latest = 1 AND purged_at IS NULL;
    `,
  },
  {
    version: 24,
    name: 'reservations_register_partial_index',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_res_register_order
        ON reservations(checkin DESC, id DESC)
        WHERE status IN ('confirmed', 'archived');
    `,
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set<number>(
    (db.prepare('SELECT version FROM _migrations').all() as Array<{ version: number }>).map(
      (r) => r.version
    )
  );

  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO _migrations (version, name) VALUES (?, ?)').run(m.version, m.name);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
