"""Durable SQLite WAL state store (with Firestore-parity schema for Cloud Run).

Stores:
- Checkpoints keyed by (source_id, availability_identity, arrival_date, conditions_hash)
- Append-only observation history (never overwritten, outside rolling 365d grid)
- Source circuit breakers (ACTIVE / BACKOFF / BLOCKED)
- Competitor relevance scores, shadow candidate observations, promotion/rollback log
- Grouped alerts with recovery deduplication
"""
from __future__ import annotations

from datetime import datetime, timedelta
import json
from pathlib import Path
import sqlite3
from typing import Any, Optional

from .models import JST, NormalizedObservation, now_jst, to_jst_iso


SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS checkpoints (
    checkpoint_key TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    price_identity TEXT NOT NULL,
    availability_identity TEXT NOT NULL,
    group_unit TEXT NOT NULL,
    arrival_date TEXT NOT NULL,
    conditions_hash TEXT NOT NULL,
    state TEXT NOT NULL,               -- pending | in_flight | write_pending_reconcile | verified | skipped_blocked | failed
    lease_owner TEXT,
    lease_expires_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_observation_id TEXT,
    last_observed_at_jst TEXT,
    last_verified_at_jst TEXT,
    last_rq_cell TEXT,
    last_comp_avail_row INTEGER,
    last_error TEXT,
    updated_at_jst TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_checkpoints_unit_date
    ON checkpoints(availability_identity, arrival_date);

CREATE TABLE IF NOT EXISTS observation_history (
    observation_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    group_unit TEXT NOT NULL,
    slot INTEGER NOT NULL,
    competitor_name TEXT NOT NULL,
    price_identity TEXT NOT NULL,
    availability_identity TEXT NOT NULL,
    arrival_date TEXT NOT NULL,
    checkout_date TEXT,
    nights INTEGER,
    quoted_adults INTEGER NOT NULL,
    quoted_children INTEGER NOT NULL,
    currency TEXT NOT NULL,
    availability_status TEXT NOT NULL,
    price_reliability TEXT NOT NULL,
    gross_stay_total_jpy INTEGER,
    mandatory_charges_jpy INTEGER,
    cleaning_component_jpy INTEGER,
    cleaning_source TEXT NOT NULL,
    raw_nightly_jpy INTEGER,
    expected_calendar_jpy INTEGER,
    rq_cell_value TEXT,
    rq_cell_ref TEXT,
    comp_avail_row INTEGER,
    observed_at_jst TEXT NOT NULL,
    recorded_at_jst TEXT NOT NULL,
    rate_restrictions TEXT,
    cancellation_terms TEXT,
    evidence_hash TEXT NOT NULL,
    warnings_json TEXT NOT NULL,
    rejected_reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_obs_lookup
    ON observation_history(group_unit, arrival_date, observed_at_jst DESC);

CREATE INDEX IF NOT EXISTS idx_obs_unit_date
    ON observation_history(availability_identity, arrival_date, observed_at_jst DESC);

CREATE TABLE IF NOT EXISTS source_circuit_breakers (
    source_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,               -- ACTIVE | BACKOFF | BLOCKED
    block_reason TEXT,                 -- CAPTCHA | ACCESS_DENIED | AUTH_EXPIRED | PERSISTENT_BLOCK
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    retry_after_jst TEXT,
    tripped_at_jst TEXT,
    recovered_at_jst TEXT,
    details TEXT
);

CREATE TABLE IF NOT EXISTS run_log (
    run_id TEXT PRIMARY KEY,
    started_at_jst TEXT NOT NULL,
    finished_at_jst TEXT,
    status TEXT NOT NULL,              -- RUNNING | SUCCESS | PARTIAL | FAILED
    target_group TEXT,
    competitor_name TEXT,
    attempted INTEGER NOT NULL DEFAULT 0,
    verified INTEGER NOT NULL DEFAULT 0,
    skipped_fresh INTEGER NOT NULL DEFAULT 0,
    skipped_blocked INTEGER NOT NULL DEFAULT 0,
    unknown_count INTEGER NOT NULL DEFAULT 0,
    heatmap_verified INTEGER NOT NULL DEFAULT 0,
    summary_json TEXT
);

CREATE TABLE IF NOT EXISTS competitor_registry (
    competitor_id TEXT PRIMARY KEY,
    group_unit TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,                -- active | shadow_candidate | retired
    replaces_id TEXT,
    effective_from_jst TEXT,
    retired_at_jst TEXT,
    retire_reason TEXT,
    relevance_score REAL,
    score_breakdown_json TEXT,
    approved_pool INTEGER NOT NULL DEFAULT 0,
    updated_at_jst TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shadow_observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id TEXT NOT NULL,
    incumbent_id TEXT NOT NULL,
    group_unit TEXT NOT NULL,
    arrival_date TEXT NOT NULL,
    availability_status TEXT NOT NULL,
    raw_nightly_jpy INTEGER,
    observed_at_jst TEXT NOT NULL,
    evidence_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
    alert_key TEXT PRIMARY KEY,
    severity TEXT NOT NULL,            -- CRITICAL | ACTION_REQUIRED | COVERAGE_DEGRADED
    state TEXT NOT NULL,               -- OPEN | RECOVERED
    first_seen_jst TEXT NOT NULL,
    last_seen_jst TEXT NOT NULL,
    recovered_at_jst TEXT,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    last_notified_jst TEXT,
    message TEXT NOT NULL
);
"""


class DurableStore:
    def __init__(self, db_path: str | Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.db_path))
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA_SQL)
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    @staticmethod
    def make_checkpoint_key(
        source_id: str, availability_identity: str, arrival_date: str, conditions_hash: str
    ) -> str:
        return f"{source_id}|{availability_identity}|{arrival_date}|{conditions_hash}"

    def acquire_checkpoint(
        self,
        source_id: str,
        price_identity: str,
        availability_identity: str,
        group_unit: str,
        arrival_date: str,
        conditions_hash: str,
        lease_owner: str,
        freshness_hours: float = 20.0,
        lease_seconds: int = 300,
        now: Optional[datetime] = None,
    ) -> tuple[bool, str, Optional[dict[str, Any]]]:
        """Atomically acquire a per-date lease. Returns (acquired, reason, existing_row)."""
        ts = now or now_jst()
        ts_iso = to_jst_iso(ts)
        lease_exp = to_jst_iso(ts + timedelta(seconds=lease_seconds))
        key = self.make_checkpoint_key(source_id, availability_identity, arrival_date, conditions_hash)

        cur = self.conn.cursor()
        cur.execute("BEGIN IMMEDIATE")
        try:
            row = cur.execute("SELECT * FROM checkpoints WHERE checkpoint_key = ?", (key,)).fetchone()
            if row:
                row_dict = dict(row)
                # Prevent duplicate work if freshly verified
                if row_dict["state"] == "verified" and row_dict["last_verified_at_jst"]:
                    last_v = datetime.fromisoformat(row_dict["last_verified_at_jst"])
                    if (ts - last_v).total_seconds() < freshness_hours * 3600:
                        self.conn.rollback()
                        return False, "already_fresh", row_dict
                # Prevent concurrent overlap if another worker holds a live lease
                if (
                    row_dict["state"] in ("in_flight", "write_pending_reconcile")
                    and row_dict["lease_owner"]
                    and row_dict["lease_owner"] != lease_owner
                    and row_dict["lease_expires_at"]
                    and datetime.fromisoformat(row_dict["lease_expires_at"]) > ts
                ):
                    self.conn.rollback()
                    return False, "leased_by_other_worker", row_dict
                next_state = (
                    "write_pending_reconcile"
                    if row_dict["state"] == "write_pending_reconcile"
                    else "in_flight"
                )
                cur.execute(
                    """UPDATE checkpoints
                       SET state=?, lease_owner=?, lease_expires_at=?, attempts=attempts+1, updated_at_jst=?
                       WHERE checkpoint_key=?""",
                    (next_state, lease_owner, lease_exp, ts_iso, key),
                )
                self.conn.commit()
                return True, next_state, row_dict

            cur.execute(
                """INSERT INTO checkpoints (
                       checkpoint_key, source_id, price_identity, availability_identity,
                       group_unit, arrival_date, conditions_hash, state,
                       lease_owner, lease_expires_at, attempts, updated_at_jst
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, 'in_flight', ?, ?, 1, ?)""",
                (
                    key,
                    source_id,
                    price_identity,
                    availability_identity,
                    group_unit,
                    arrival_date,
                    conditions_hash,
                    lease_owner,
                    lease_exp,
                    ts_iso,
                ),
            )
            self.conn.commit()
            return True, "in_flight", None
        except Exception:
            self.conn.rollback()
            raise

    def mark_write_pending_reconcile(
        self,
        checkpoint_key: str,
        observation_id: str,
        observed_at_jst: str,
        rq_cell: str,
        comp_avail_row: int,
        error_msg: str,
        now: Optional[datetime] = None,
    ) -> None:
        ts_iso = to_jst_iso(now or now_jst())
        self.conn.execute(
            """UPDATE checkpoints
               SET state='write_pending_reconcile',
                   last_observation_id=?, last_observed_at_jst=?,
                   last_rq_cell=?, last_comp_avail_row=?,
                   last_error=?, updated_at_jst=?
               WHERE checkpoint_key=?""",
            (observation_id, observed_at_jst, rq_cell, comp_avail_row, error_msg, ts_iso, checkpoint_key),
        )
        self.conn.commit()

    def mark_verified(
        self,
        checkpoint_key: str,
        obs: NormalizedObservation,
        rq_cell_ref: str,
        comp_avail_row: int,
        now: Optional[datetime] = None,
    ) -> None:
        ts_iso = to_jst_iso(now or now_jst())
        cur = self.conn.cursor()
        cur.execute("BEGIN IMMEDIATE")
        try:
            cur.execute(
                """UPDATE checkpoints
                   SET state='verified', lease_owner=NULL, lease_expires_at=NULL,
                       last_observation_id=?, last_observed_at_jst=?, last_verified_at_jst=?,
                       last_rq_cell=?, last_comp_avail_row=?, last_error=NULL, updated_at_jst=?
                   WHERE checkpoint_key=?""",
                (
                    obs.observation_id,
                    obs.observed_at_jst,
                    ts_iso,
                    rq_cell_ref,
                    comp_avail_row,
                    ts_iso,
                    checkpoint_key,
                ),
            )
            cur.execute(
                """INSERT OR IGNORE INTO observation_history (
                       observation_id, run_id, source_id, source_ref, group_unit, slot,
                       competitor_name, price_identity, availability_identity, arrival_date,
                       checkout_date, nights, quoted_adults, quoted_children, currency,
                       availability_status, price_reliability, gross_stay_total_jpy,
                       mandatory_charges_jpy, cleaning_component_jpy, cleaning_source,
                       raw_nightly_jpy, expected_calendar_jpy, rq_cell_value, rq_cell_ref,
                       comp_avail_row, observed_at_jst, recorded_at_jst, rate_restrictions,
                       cancellation_terms, evidence_hash, warnings_json, rejected_reason
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    obs.observation_id,
                    obs.run_id,
                    obs.source_id,
                    obs.source_ref,
                    obs.group_unit,
                    obs.slot,
                    obs.competitor_name,
                    obs.price_identity,
                    obs.availability_identity,
                    obs.arrival_date,
                    obs.checkout_date,
                    obs.nights,
                    obs.quoted_adults,
                    obs.quoted_children,
                    obs.currency,
                    obs.availability_status,
                    obs.price_reliability,
                    obs.gross_stay_total_jpy,
                    obs.mandatory_charges_jpy,
                    obs.cleaning_component_jpy,
                    obs.cleaning_source,
                    obs.raw_nightly_jpy,
                    obs.expected_calendar_jpy,
                    "" if obs.rq_cell_value is None else str(obs.rq_cell_value),
                    rq_cell_ref,
                    comp_avail_row,
                    obs.observed_at_jst,
                    ts_iso,
                    obs.rate_restrictions,
                    obs.cancellation_terms,
                    obs.evidence_hash,
                    json.dumps(obs.validation_warnings),
                    obs.rejected_reason,
                ),
            )
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise

    def mark_checkpoint_state(
        self, checkpoint_key: str, state: str, error_msg: str = "", now: Optional[datetime] = None
    ) -> None:
        ts_iso = to_jst_iso(now or now_jst())
        self.conn.execute(
            """UPDATE checkpoints
               SET state=?, lease_owner=NULL, lease_expires_at=NULL, last_error=?, updated_at_jst=?
               WHERE checkpoint_key=?""",
            (state, error_msg, ts_iso, checkpoint_key),
        )
        self.conn.commit()

    # --- Source circuit breakers ---
    def get_source_breaker(self, source_id: str) -> dict[str, Any]:
        row = self.conn.execute(
            "SELECT * FROM source_circuit_breakers WHERE source_id = ?", (source_id,)
        ).fetchone()
        if not row:
            return {"source_id": source_id, "state": "ACTIVE", "consecutive_failures": 0}
        return dict(row)

    def trip_source_blocked(
        self, source_id: str, reason: str, details: str, now: Optional[datetime] = None
    ) -> None:
        ts_iso = to_jst_iso(now or now_jst())
        self.conn.execute(
            """INSERT INTO source_circuit_breakers (
                   source_id, state, block_reason, consecutive_failures, tripped_at_jst, details
               ) VALUES (?, 'BLOCKED', ?, 1, ?, ?)
               ON CONFLICT(source_id) DO UPDATE SET
                   state='BLOCKED', block_reason=excluded.block_reason,
                   consecutive_failures=consecutive_failures+1,
                   tripped_at_jst=excluded.tripped_at_jst, details=excluded.details""",
            (source_id, reason, ts_iso, details),
        )
        self.conn.commit()

    def record_source_backoff(
        self,
        source_id: str,
        retry_after_seconds: int,
        details: str,
        now: Optional[datetime] = None,
    ) -> None:
        ts = now or now_jst()
        retry_iso = to_jst_iso(ts + timedelta(seconds=retry_after_seconds))
        self.conn.execute(
            """INSERT INTO source_circuit_breakers (
                   source_id, state, consecutive_failures, retry_after_jst, details
               ) VALUES (?, 'BACKOFF', 1, ?, ?)
               ON CONFLICT(source_id) DO UPDATE SET
                   state='BACKOFF',
                   consecutive_failures=consecutive_failures+1,
                   retry_after_jst=excluded.retry_after_jst,
                   details=excluded.details""",
            (source_id, retry_iso, details),
        )
        self.conn.commit()

    def record_source_success(self, source_id: str, now: Optional[datetime] = None) -> bool:
        """Reset transient backoff and return True if recovering from a degraded state."""
        existing = self.get_source_breaker(source_id)
        was_degraded = existing["state"] in ("BACKOFF", "BLOCKED")
        ts_iso = to_jst_iso(now or now_jst())
        self.conn.execute(
            """INSERT INTO source_circuit_breakers (
                   source_id, state, block_reason, consecutive_failures, retry_after_jst, recovered_at_jst, details
               ) VALUES (?, 'ACTIVE', NULL, 0, NULL, ?, 'OK')
               ON CONFLICT(source_id) DO UPDATE SET
                   state='ACTIVE', block_reason=NULL, consecutive_failures=0,
                   retry_after_jst=NULL, recovered_at_jst=excluded.recovered_at_jst, details='OK'""",
            (source_id, ts_iso),
        )
        self.conn.commit()
        return was_degraded

    # --- Grouped Alerts ---
    def raise_alert(
        self, alert_key: str, severity: str, message: str, now: Optional[datetime] = None
    ) -> bool:
        """Group repeat alerts; return True only when an external notification should fire."""
        ts_iso = to_jst_iso(now or now_jst())
        row = self.conn.execute("SELECT * FROM alert_events WHERE alert_key = ?", (alert_key,)).fetchone()
        if row and row["state"] == "OPEN":
            self.conn.execute(
                """UPDATE alert_events
                   SET last_seen_jst=?, occurrence_count=occurrence_count+1, message=?
                   WHERE alert_key=?""",
                (ts_iso, message, alert_key),
            )
            self.conn.commit()
            return False  # Grouped; suppress duplicate alert!
        self.conn.execute(
            """INSERT INTO alert_events (
                   alert_key, severity, state, first_seen_jst, last_seen_jst,
                   occurrence_count, last_notified_jst, message
               ) VALUES (?, ?, 'OPEN', ?, ?, 1, ?, ?)
               ON CONFLICT(alert_key) DO UPDATE SET
                   severity=excluded.severity, state='OPEN',
                   first_seen_jst=excluded.first_seen_jst, last_seen_jst=excluded.last_seen_jst,
                   recovered_at_jst=NULL, occurrence_count=1,
                   last_notified_jst=excluded.last_notified_jst, message=excluded.message""",
            (alert_key, severity, ts_iso, ts_iso, ts_iso, message),
        )
        self.conn.commit()
        return True

    def resolve_alert(self, alert_key: str, recovery_msg: str, now: Optional[datetime] = None) -> bool:
        """Mark alert recovered; return True once to send a single recovery notice."""
        row = self.conn.execute("SELECT * FROM alert_events WHERE alert_key = ?", (alert_key,)).fetchone()
        if not row or row["state"] != "OPEN":
            return False
        ts_iso = to_jst_iso(now or now_jst())
        self.conn.execute(
            """UPDATE alert_events
               SET state='RECOVERED', recovered_at_jst=?, message=?
               WHERE alert_key=?""",
            (ts_iso, recovery_msg, alert_key),
        )
        self.conn.commit()
        return True

    # --- Latest observation queries for Day Lookup & Retention ---
    def latest_observations_for_group_date(self, group_unit: str, arrival_date: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT oh.*
               FROM observation_history oh
               INNER JOIN (
                   SELECT availability_identity, MAX(observed_at_jst) AS max_ts
                   FROM observation_history
                   WHERE group_unit = ? AND arrival_date = ?
                   GROUP BY availability_identity
               ) latest
               ON oh.availability_identity = latest.availability_identity
               AND oh.observed_at_jst = latest.max_ts
               WHERE oh.group_unit = ? AND oh.arrival_date = ?
               ORDER BY oh.slot ASC""",
            (group_unit, arrival_date, group_unit, arrival_date),
        ).fetchall()
        return [dict(r) for r in rows]

    def history_count(self, availability_identity: str, arrival_date: str) -> int:
        row = self.conn.execute(
            "SELECT COUNT(*) AS c FROM observation_history WHERE availability_identity=? AND arrival_date=?",
            (availability_identity, arrival_date),
        ).fetchone()
        return int(row["c"])
