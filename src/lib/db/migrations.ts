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
