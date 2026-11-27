"""Core per-date atomic sync engine with checkpointing, timeout reconciliation, and circuit breakers.

Strict execution contract per arrival date:
  1. Acquire durable checkpoint lease (prevents overlap & duplicate writes)
  2. Fetch from primary authorized source (or authorized alternate if primary is BLOCKED)
  3. Validate & normalize (wrong room / stale date / party mismatch -> U, never X)
  4. Resolve LIVE RQ_Comp date column & exact canonical Comp_Avail row immediately before writing
  5. Preserve prior RQ_Comp cell note
  6. Single atomic write covering ONLY that one date on RQ_Comp + Comp_Avail
     - On write timeout: mark write_pending_reconcile, read back BOTH tabs first;
       reconcile without retrying if already landed; re-resolve live date col before retry if not!
  7. Read back BOTH RQ_Comp & Comp_Avail AND verify date header still matches arrival_date
     and Calendar cell has no REVIEW:/#ERROR!
  8. Mark checkpoint verified and append immutable record to observation_history
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import json
import logging
import time
import uuid
from typing import Any, Callable, Optional

from .models import (
    CompetitorSpec,
    NormalizedObservation,
    now_jst,
    to_jst_iso,
)
from .normalizer import merge_preserving_prior_note, validate_and_normalize
from .sheets_backend import AtomicDateWritePlan, SheetsBackend, SheetsWriteTimeoutError
from .sources import HardSourceBlockError, SourceAdapter, TransientSourceError
from .store import DurableStore

logger = logging.getLogger("comp_refresh.engine")


@dataclass
class DateSyncOutcome:
    arrival_date: str
    status: str  # verified | reconciled_after_timeout | skipped_fresh | skipped_blocked | skipped_out_of_window | failed
    source_id: str = ""
    availability_status: str = ""
    raw_nightly_jpy: Optional[int] = None
    rq_cell: str = ""
    comp_avail_row: Optional[int] = None
    observation_id: str = ""
    details: str = ""
    warnings: list[str] = field(default_factory=list)


@dataclass
class CompetitorRunSummary:
    run_id: str
    group_unit: str
    competitor_name: str
    availability_identity: str
    dates_requested: int
    verified_count: int = 0
    reconciled_count: int = 0
    skipped_fresh_count: int = 0
    skipped_blocked_count: int = 0
    unknown_count: int = 0
    unavailable_count: int = 0
    available_count: int = 0
    failed_count: int = 0
    outcomes: list[DateSyncOutcome] = field(default_factory=list)
    alerts_emitted: list[str] = field(default_factory=list)
    next_competitor: str = ""

    def to_report_dict(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "group_unit": self.group_unit,
            "competitor": self.competitor_name,
            "availability_identity": self.availability_identity,
            "dates_requested": self.dates_requested,
            "verified": self.verified_count,
            "reconciled_after_timeout": self.reconciled_count,
            "skipped_fresh": self.skipped_fresh_count,
            "skipped_blocked_retained_last": self.skipped_blocked_count,
            "status_breakdown": {
                "A": self.available_count,
                "X": self.unavailable_count,
                "U": self.unknown_count,
            },
            "failed": self.failed_count,
            "alerts_emitted": self.alerts_emitted,
            "next_competitor": self.next_competitor,
        }


class CompetitorSyncEngine:
    def __init__(
        self,
        store: DurableStore,
        backend: SheetsBackend,
        sources: dict[str, SourceAdapter],
        worker_id: Optional[str] = None,
        max_transient_retries: int = 3,
        base_backoff_seconds: float = 0.05,
        sleep_fn: Callable[[float], None] = time.sleep,
        clock_fn: Callable[[], datetime] = now_jst,
        freshness_hours: float = 20.0,
    ):
        self.store = store
        self.backend = backend
        self.sources = sources
        self.worker_id = worker_id or f"worker-{uuid.uuid4().hex[:8]}"
        self.max_transient_retries = max_transient_retries
        self.base_backoff_seconds = base_backoff_seconds
        self.sleep = sleep_fn
        self.clock = clock_fn
        self.freshness_hours = freshness_hours

    def _log_structured(self, event: str, **kwargs: Any) -> None:
        payload = {"ts_jst": to_jst_iso(self.clock()), "event": event, "worker": self.worker_id, **kwargs}
        logger.info(json.dumps(payload, default=str))

    def _select_active_source(self, spec: CompetitorSpec) -> tuple[Optional[SourceAdapter], list[str]]:
        """Select primary source if ACTIVE; fall back only to already-authorized alternate if BLOCKED."""
        notes: list[str] = []
        candidates = [spec.primary_source] + list(spec.alternate_sources)
        for src_id in candidates:
            adapter = self.sources.get(src_id)
            if not adapter:
                notes.append(f"source '{src_id}' not configured")
                continue
            breaker = self.store.get_source_breaker(src_id)
            if breaker["state"] == "BLOCKED":
                notes.append(f"source '{src_id}' is BLOCKED ({breaker.get('block_reason')})")
                continue
            if not adapter.supports(spec):
                notes.append(f"source '{src_id}' does not support {spec.price_identity}")
                continue
            return adapter, notes
        return None, notes

    def _fetch_with_recovery(
        self,
        spec: CompetitorSpec,
        arrival_date: str,
        alerts_out: list[str],
    ) -> tuple[Optional[SourceAdapter], Optional[Any], str]:
        """Fetch raw quote with bounded backoff on transient errors and circuit-breaker on hard blocks."""
        tried: set[str] = set()
        while True:
            adapter, skip_notes = self._select_active_source(spec)
            if not adapter or adapter.source_id in tried:
                return None, None, "; ".join(skip_notes) or "no authorized source available"
            tried.add(adapter.source_id)

            for attempt in range(1, self.max_transient_retries + 1):
                try:
                    raw = adapter.fetch_quote(spec, arrival_date)
                    recovered = self.store.record_source_success(adapter.source_id, now=self.clock())
                    if recovered:
                        if self.store.resolve_alert(
                            f"source:{adapter.source_id}",
                            f"Source {adapter.source_id} recovered on {spec.name} {arrival_date}",
                            now=self.clock(),
                        ):
                            alerts_out.append(f"RECOVERED: source:{adapter.source_id}")
                    return adapter, raw, ""
                except HardSourceBlockError as exc:
                    self.store.trip_source_blocked(adapter.source_id, exc.reason, str(exc), now=self.clock())
                    self._log_structured(
                        "source_blocked",
                        source_id=adapter.source_id,
                        reason=exc.reason,
                        competitor=spec.name,
                        arrival_date=arrival_date,
                        message=str(exc),
                    )
                    if self.store.raise_alert(
                        f"source_block:{adapter.source_id}",
                        "ACTION_REQUIRED",
                        f"Source {adapter.source_id} blocked ({exc.reason}): {exc}. Stopped source without bypass.",
                        now=self.clock(),
                    ):
                        alerts_out.append(f"ACTION_REQUIRED: source_block:{adapter.source_id} ({exc.reason})")
                    # Break inner retry loop; outer loop checks if an already-authorized alternate exists
                    break
                except TransientSourceError as exc:
                    wait_s = (
                        float(exc.retry_after_seconds)
                        if exc.retry_after_seconds is not None
                        else self.base_backoff_seconds * (2 ** (attempt - 1))
                    )
                    self.store.record_source_backoff(
                        adapter.source_id, max(1, int(wait_s)), str(exc), now=self.clock()
                    )
                    self._log_structured(
                        "source_transient_error",
                        source_id=adapter.source_id,
                        attempt=attempt,
                        backoff_s=wait_s,
                        error=str(exc),
                    )
                    if attempt < self.max_transient_retries:
                        self.sleep(min(wait_s, 30.0))
                    else:
                        return adapter, None, f"Exhausted transient retries on {adapter.source_id}: {exc}"
                except KeyError as exc:
                    return adapter, None, str(exc)

    def _verify_readback(
        self,
        spec: CompetitorSpec,
        obs: NormalizedObservation,
        expected_arrival_date: str,
        comp_avail_row: int,
    ) -> tuple[bool, str, str]:
        """Re-read live date header + RQ_Comp + Comp_Avail + Calendar to confirm exact landing.

        Returns (ok, resolved_rq_cell_ref, mismatch_reason).
        """
        headers = self.backend.get_rq_date_headers()
        if expected_arrival_date not in headers:
            return False, "", f"Arrival date {expected_arrival_date} no longer in live RQ_Comp window (rolled past)."
        _, col_letter = headers[expected_arrival_date]
        rq_cell_ref = f"RQ_Comp!{col_letter}{spec.rq_row}"

        actual_rq_val, actual_rq_note = self.backend.get_rq_cell(spec.rq_row, col_letter)
        # Compare RQ_Comp value
        if isinstance(obs.rq_cell_value, int):
            try:
                num_ok = int(float(str(actual_rq_val).replace(",", ""))) == obs.rq_cell_value
            except (ValueError, TypeError):
                num_ok = False
            if not num_ok:
                return False, rq_cell_ref, f"RQ_Comp value mismatch at {rq_cell_ref}: expected {obs.rq_cell_value}, got {actual_rq_val!r}"
        else:
            if str(actual_rq_val or "") != str(obs.rq_cell_value or ""):
                return False, rq_cell_ref, f"RQ_Comp value mismatch at {rq_cell_ref}: expected {obs.rq_cell_value!r}, got {actual_rq_val!r}"

        # Confirm our observation timestamp or evidence marker is present in the RQ_Comp note
        if obs.observed_at_jst not in actual_rq_note:
            return False, rq_cell_ref, f"RQ_Comp note at {rq_cell_ref} missing observation timestamp {obs.observed_at_jst}"

        # Verify Comp_Avail canonical row
        ca_row = self.backend.get_comp_avail_row(comp_avail_row)
        if len(ca_row) < 6:
            return False, rq_cell_ref, f"Comp_Avail row {comp_avail_row} incomplete: {ca_row!r}"
        if (
            str(ca_row[2]).strip() != str(obs.availability_identity)
            or str(ca_row[3]).strip()[:10] != expected_arrival_date
            or str(ca_row[4]).strip().upper() != obs.availability_status
            or str(ca_row[5]).strip() != obs.observed_at_jst
        ):
            return (
                False,
                rq_cell_ref,
                f"Comp_Avail row {comp_avail_row} mismatch: got {ca_row!r}",
            )

        # Verify Calendar recalculated without REVIEW: or #ERROR!
        cal_val = self.backend.get_calendar_cell(spec.cal_row, col_letter)
        if isinstance(cal_val, str) and (cal_val.startswith("REVIEW:") or cal_val.startswith("#")):
            return False, rq_cell_ref, f"Calendar!{col_letter}{spec.cal_row} returned formula warning/error: {cal_val!r}"

        return True, rq_cell_ref, ""

    def sync_single_date(
        self,
        spec: CompetitorSpec,
        arrival_date: str,
        run_id: str,
        alerts_out: list[str],
        force_refresh: bool = False,
    ) -> DateSyncOutcome:
        """Execute strict per-date resolve -> validate -> atomic write -> readback -> mark verified."""
        cond_hash = spec.quote_conditions_hash()

        # Check active authorized source first so blocked source doesn't waste leases
        adapter_preview, skip_notes = self._select_active_source(spec)
        if not adapter_preview:
            return DateSyncOutcome(
                arrival_date=arrival_date,
                status="skipped_blocked",
                source_id=spec.primary_source,
                details=f"Retained last verified observation; no active authorized source ({'; '.join(skip_notes)})",
            )

        fresh_hrs = 0.0 if force_refresh else self.freshness_hours
        acquired, lease_state, existing_cp = self.store.acquire_checkpoint(
            source_id=adapter_preview.source_id,
            price_identity=spec.price_identity,
            availability_identity=spec.availability_identity,
            group_unit=spec.group_unit,
            arrival_date=arrival_date,
            conditions_hash=cond_hash,
            lease_owner=self.worker_id,
            freshness_hours=fresh_hrs,
            now=self.clock(),
        )
        cp_key = self.store.make_checkpoint_key(
            adapter_preview.source_id, spec.availability_identity, arrival_date, cond_hash
        )
        if not acquired:
            return DateSyncOutcome(
                arrival_date=arrival_date,
                status="skipped_fresh",
                source_id=adapter_preview.source_id,
                details=f"Checkpoint skipped ({lease_state})",
            )

        # Step A: Fetch raw observation (with transient backoff & hard-block fallback)
        used_adapter, raw_obs, fetch_err = self._fetch_with_recovery(spec, arrival_date, alerts_out)
        if used_adapter is None:
            self.store.mark_checkpoint_state(cp_key, "skipped_blocked", fetch_err, now=self.clock())
            return DateSyncOutcome(
                arrival_date=arrival_date,
                status="skipped_blocked",
                source_id=adapter_preview.source_id,
                details=f"Source blocked; retained last verified result. {fetch_err}",
            )
        if raw_obs is None:
            self.store.mark_checkpoint_state(cp_key, "failed", fetch_err, now=self.clock())
            return DateSyncOutcome(
                arrival_date=arrival_date,
                status="failed",
                source_id=used_adapter.source_id,
                details=fetch_err,
            )

        # If we fell back to an alternate authorized source, align checkpoint key to that source
        if used_adapter.source_id != adapter_preview.source_id:
            self.store.mark_checkpoint_state(cp_key, "skipped_blocked", "Fell back to authorized alternate", now=self.clock())
            cp_key = self.store.make_checkpoint_key(
                used_adapter.source_id, spec.availability_identity, arrival_date, cond_hash
            )
            self.store.acquire_checkpoint(
                source_id=used_adapter.source_id,
                price_identity=spec.price_identity,
                availability_identity=spec.availability_identity,
                group_unit=spec.group_unit,
                arrival_date=arrival_date,
                conditions_hash=cond_hash,
                lease_owner=self.worker_id,
                freshness_hours=0.0,
                now=self.clock(),
            )

        # Step B: Validate & Normalize (never turns unknown/mismatch into X!)
        obs = validate_and_normalize(spec, arrival_date, raw_obs, run_id=run_id)

        # Step C: Resolve live date column & canonical Comp_Avail row, write atomically, reconcile on timeout!
        max_write_attempts = 2
        reconciled_after_timeout = False
        for write_attempt in range(1, max_write_attempts + 1):
            headers = self.backend.get_rq_date_headers()
            if arrival_date not in headers:
                self.store.mark_checkpoint_state(
                    cp_key, "failed", f"Date {arrival_date} outside live RQ_Comp 365-day window", now=self.clock()
                )
                return DateSyncOutcome(
                    arrival_date=arrival_date,
                    status="skipped_out_of_window",
                    source_id=obs.source_id,
                    availability_status=obs.availability_status,
                    details=f"Date {arrival_date} not in live RQ_Comp window; saved to history only if needed.",
                )
            col_idx, col_letter = headers[arrival_date]
            rq_cell_ref = f"RQ_Comp!{col_letter}{spec.rq_row}"

            # Read existing RQ_Comp cell to preserve prior note evidence!
            _, prior_note = self.backend.get_rq_cell(spec.rq_row, col_letter)
            merged_note = merge_preserving_prior_note(obs.rq_cell_note, prior_note)

            existing_ca_row, next_ca_row = self.backend.find_comp_avail_row(
                spec.availability_identity, arrival_date
            )
            target_ca_row = existing_ca_row if existing_ca_row is not None else next_ca_row
            ca_values = [
                spec.group_unit,
                spec.slot,
                str(spec.availability_identity),
                arrival_date,
                obs.availability_status,
                obs.observed_at_jst,
            ]

            plan = AtomicDateWritePlan(
                rq_row=spec.rq_row,
                rq_col_idx=col_idx,
                rq_col_letter=col_letter,
                arrival_date=arrival_date,
                rq_value=obs.rq_cell_value,
                rq_note=merged_note,
                comp_avail_row=target_ca_row,
                comp_avail_values=ca_values,
            )

            try:
                self.backend.atomic_write_single_date(plan)
            except SheetsWriteTimeoutError as exc:
                self.store.mark_write_pending_reconcile(
                    cp_key, obs.observation_id, obs.observed_at_jst, rq_cell_ref, target_ca_row, str(exc), now=self.clock()
                )
                self._log_structured(
                    "sheets_write_timeout_reconciling",
                    competitor=spec.name,
                    arrival_date=arrival_date,
                    rq_cell=rq_cell_ref,
                    comp_avail_row=target_ca_row,
                )
                # CRITICAL: Read back BOTH tabs before retrying!
                ok, verified_ref, reason = self._verify_readback(spec, obs, arrival_date, target_ca_row)
                if ok:
                    reconciled_after_timeout = True
                    self.store.mark_verified(cp_key, obs, verified_ref, target_ca_row, now=self.clock())
                    self._log_structured(
                        "sheets_timeout_reconciled_already_committed",
                        competitor=spec.name,
                        arrival_date=arrival_date,
                        rq_cell=verified_ref,
                        comp_avail_row=target_ca_row,
                    )
                    return DateSyncOutcome(
                        arrival_date=arrival_date,
                        status="reconciled_after_timeout",
                        source_id=obs.source_id,
                        availability_status=obs.availability_status,
                        raw_nightly_jpy=obs.raw_nightly_jpy,
                        rq_cell=verified_ref,
                        comp_avail_row=target_ca_row,
                        observation_id=obs.observation_id,
                        details="Write timed out, read-back proved atomic write landed cleanly; marked verified with zero duplicate retry.",
                        warnings=obs.validation_warnings,
                    )
                # Not landed yet — re-resolve live date column on next loop iteration!
                if write_attempt < max_write_attempts:
                    self.sleep(self.base_backoff_seconds)
                    continue
                self.store.mark_checkpoint_state(cp_key, "failed", f"Write timeout & reconcile failed: {reason}", now=self.clock())
                return DateSyncOutcome(
                    arrival_date=arrival_date,
                    status="failed",
                    source_id=obs.source_id,
                    details=f"Write timeout and retry failed: {reason}",
                )

            # Step D: Mandatory read-back verification of BOTH RQ_Comp and Comp_Avail (+ header stability!)
            ok, verified_ref, reason = self._verify_readback(spec, obs, arrival_date, target_ca_row)
            if ok:
                self.store.mark_verified(cp_key, obs, verified_ref, target_ca_row, now=self.clock())
                self._log_structured(
                    "date_verified",
                    competitor=spec.name,
                    arrival_date=arrival_date,
                    rq_cell=verified_ref,
                    comp_avail_row=target_ca_row,
                    status=obs.availability_status,
                    raw_nightly_jpy=obs.raw_nightly_jpy,
                )
                return DateSyncOutcome(
                    arrival_date=arrival_date,
                    status="verified",
                    source_id=obs.source_id,
                    availability_status=obs.availability_status,
                    raw_nightly_jpy=obs.raw_nightly_jpy,
                    rq_cell=verified_ref,
                    comp_avail_row=target_ca_row,
                    observation_id=obs.observation_id,
                    details="Verified on RQ_Comp, Comp_Avail, and Calendar.",
                    warnings=obs.validation_warnings,
                )

            # Header shifted (e.g., midnight JST rollover mid-write) or readback mismatch!
            self._log_structured(
                "readback_mismatch_retrying",
                attempt=write_attempt,
                competitor=spec.name,
                arrival_date=arrival_date,
                reason=reason,
            )
            if write_attempt < max_write_attempts:
                continue
            self.store.mark_checkpoint_state(cp_key, "failed", f"Read-back verification failed: {reason}", now=self.clock())
            if self.store.raise_alert(
                f"write_verify:{spec.availability_identity}:{arrival_date}",
                "CRITICAL",
                f"Write/read-back mismatch for {spec.name} {arrival_date}: {reason}",
                now=self.clock(),
            ):
                alerts_out.append(f"CRITICAL: write_verify:{spec.name}:{arrival_date}")
            return DateSyncOutcome(
                arrival_date=arrival_date,
                status="failed",
                source_id=obs.source_id,
                details=reason,
            )

        return DateSyncOutcome(arrival_date=arrival_date, status="failed", details="Unexpected loop exit")

    def sync_competitor(
        self,
        spec: CompetitorSpec,
        arrival_dates: list[str],
        run_id: Optional[str] = None,
        next_competitor: str = "",
        force_refresh: bool = False,
        crash_after_n_dates: Optional[int] = None,
    ) -> CompetitorRunSummary:
        """Process one competitor date-by-date (never batching dates)."""
        rid = run_id or f"COMP-{self.clock().strftime('%Y%m%dT%H%M%S')}JST-{uuid.uuid4().hex[:6]}"
        summary = CompetitorRunSummary(
            run_id=rid,
            group_unit=spec.group_unit,
            competitor_name=spec.name,
            availability_identity=spec.availability_identity,
            dates_requested=len(arrival_dates),
            next_competitor=next_competitor,
        )
        processed_new = 0
        for d in arrival_dates:
            outcome = self.sync_single_date(
                spec, d, run_id=rid, alerts_out=summary.alerts_emitted, force_refresh=force_refresh
            )
            summary.outcomes.append(outcome)
            if outcome.status == "verified":
                summary.verified_count += 1
                processed_new += 1
            elif outcome.status == "reconciled_after_timeout":
                summary.reconciled_count += 1
                summary.verified_count += 1
                processed_new += 1
            elif outcome.status == "skipped_fresh":
                summary.skipped_fresh_count += 1
            elif outcome.status == "skipped_blocked":
                summary.skipped_blocked_count += 1
            elif outcome.status == "failed":
                summary.failed_count += 1

            if outcome.availability_status == "A":
                summary.available_count += 1
            elif outcome.availability_status == "X":
                summary.unavailable_count += 1
            elif outcome.availability_status == "U":
                summary.unknown_count += 1

            if crash_after_n_dates is not None and processed_new >= crash_after_n_dates:
                raise RuntimeError(
                    f"Simulated worker crash after {processed_new} verified date(s) (last verified: {d})."
                )

        return summary
