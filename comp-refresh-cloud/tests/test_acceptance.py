"""Comprehensive acceptance test suite covering all required replays and fault simulations:

1. Five-date Tokinoma competitor (Eclat) replay — exact cleaning deduction once, Calendar
   guest normalization applied once, Comp_Avail canonical rows, preserved prior notes,
   zero unrelated cells updated.
2. Mid-run crash recovery — crashes after 2 verified dates, restarts cleanly, resumes at
   date #3 without rewriting or duplicating dates #1-#2.
3. Source block (CAPTCHA / ACCESS_DENIED) — stops blocked source without bypass/IP rotation,
   blocks Airbnb/Booking automated browser access by default, falls back ONLY to an already
   authorized alternate source matching exact unit/conditions, otherwise retains last verified
   result with age and continues unaffected listings.
4. Sheets write timeout — tests BOTH timeout-after-commit (reconciles via read-back with ZERO
   duplicate writes) AND timeout-before-commit (re-resolves and retries cleanly).
5. Midnight JST rollover — date window shifts left by 1 column mid-run; engine dynamically
   resolves the new column (H -> G), writes to the exact shifted column, touches zero unrelated cells.
6. Wrong-room quote — rejects neighbouring apartment & parent-property fallback, records status 'U'
   (unknown), NEVER converts unknown to 'X' (unavailable/occupancy), never writes wrong price.
7. Unavailable date (X), checkout-only (CI), and available-with-unreliable-price (A + NR) —
   verifies exact status separation and Heatmap X/(A+X) denominator excluding CI & U.
8. Competitor relevance scoring, shadow observations, approval gate & opt-in auto-promotion
   (history strictly isolated; never flags peak-date X or temporary source outage).
9. Live workbook write-protection safety guard.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
import tempfile
import unittest

from comp_refresh.catalog import sample_special_competitors, tokinoma_competitors
from comp_refresh.engine import CompetitorSyncEngine
from comp_refresh.heatmap_verifier import compute_expected_period_proxy, resolve_latest_statuses
from comp_refresh.lookup import lookup_day
from comp_refresh.models import JST, LIVE_WORKBOOK_ID, RawQuoteObservation, to_jst_iso
from comp_refresh.relevance import (
    AutoPromotionPolicy,
    HealthSignals,
    RelevanceInputs,
    compute_relevance_score,
    evaluate_promotion,
    evaluate_replacement_flag,
    record_shadow_observation,
)
from comp_refresh.scheduler import estimate_volume_and_cost, order_competitor_queue, rolling_365_dates_jst
from comp_refresh.sheets_backend import GSheetsCLIBackend, InMemoryWorkbookBackend
from comp_refresh.sources import (
    AuthorizedBrowserAdapter,
    HardSourceBlockError,
    ManualIntakeAdapter,
    SourceAdapter,
    TransientSourceError,
)
from comp_refresh.store import DurableStore


FIXED_NOW = datetime(2026, 11, 24, 9, 0, 0, tzinfo=JST)
ECLAT_ID = "1578736845458984149"


def _make_eclat_five_dates() -> dict[tuple[str, str], RawQuoteObservation]:
    """Five realistic Tokinoma Eclat dates (2026-11-25..2026-11-29):
    - 11-25: X (unavailable for check-in)
    - 11-26: A, gross 76,300 includes cleaning 25,300 -> raw 51,000, Calendar = 51,000 + (10-13)*2,000 = 45,000
    - 11-27: A, gross 81,300 includes cleaning 25,300 -> raw 56,000, Calendar = 50,000
    - 11-28: A, 2-night min stay (shortest eligible), gross 139,300 incl cleaning 25,300 -> raw 57,000, Calendar = 51,000
    - 11-29: A, accommodation subtotal 57,000 (cleaning already excluded -> MUST NOT deduct twice!) -> raw 57,000
    """
    return {
        (ECLAT_ID, "2026-11-25"): RawQuoteObservation(
            source_id="manual_intake",
            source_ref="intake://tokinoma-20261124/eclat-1125",
            observed_at_jst="2026-11-24T09:01:00.000+09:00",
            observed_unit_id=ECLAT_ID,
            observed_property_name="Eclat [5BR / 16 guests]",
            arrival_date="2026-11-25",
            checkout_date=None,
            nights=None,
            adults=10,
            children=0,
            currency="JPY",
            availability_status="X",
            evidence_summary="Calendar explicitly disabled 2026-11-25 for check-in.",
        ),
        (ECLAT_ID, "2026-11-26"): RawQuoteObservation(
            source_id="manual_intake",
            source_ref="intake://tokinoma-20261124/eclat-1126",
            observed_at_jst="2026-11-24T09:02:00.000+09:00",
            observed_unit_id=ECLAT_ID,
            observed_property_name="Eclat [5BR / 16 guests]",
            arrival_date="2026-11-26",
            checkout_date="2026-11-27",
            nights=1,
            adults=10,
            children=0,
            currency="JPY",
            availability_status="A",
            gross_stay_total_jpy=76300,
            observed_cleaning_jpy=None,  # Uses configured 25,300 cleanly
            cleaning_included_in_gross=True,
            rate_restrictions="1-night min stay",
            cancellation_terms="Moderate",
        ),
        (ECLAT_ID, "2026-11-27"): RawQuoteObservation(
            source_id="manual_intake",
            source_ref="intake://tokinoma-20261124/eclat-1127",
            observed_at_jst="2026-11-24T09:03:00.000+09:00",
            observed_unit_id=ECLAT_ID,
            observed_property_name="Eclat [5BR / 16 guests]",
            arrival_date="2026-11-27",
            checkout_date="2026-11-28",
            nights=1,
            adults=10,
            children=0,
            currency="JPY",
            availability_status="A",
            gross_stay_total_jpy=81300,
            observed_cleaning_jpy=25300,  # Observed cleaning
            cleaning_included_in_gross=True,
            rate_restrictions="1-night min stay",
            cancellation_terms="Moderate",
        ),
        (ECLAT_ID, "2026-11-28"): RawQuoteObservation(
            source_id="manual_intake",
            source_ref="intake://tokinoma-20261124/eclat-1128",
            observed_at_jst="2026-11-24T09:04:00.000+09:00",
            observed_unit_id=ECLAT_ID,
            observed_property_name="Eclat [5BR / 16 guests]",
            arrival_date="2026-11-28",
            checkout_date="2026-11-30",
            nights=2,
            adults=10,
            children=0,
            currency="JPY",
            availability_status="A",
            gross_stay_total_jpy=139300,  # (139300 - 25300) / 2 = 57000
            observed_cleaning_jpy=25300,
            cleaning_included_in_gross=True,
            rate_restrictions="2-night minimum stay enforced on weekend",
            cancellation_terms="Moderate",
        ),
        (ECLAT_ID, "2026-11-29"): RawQuoteObservation(
            source_id="manual_intake",
            source_ref="intake://tokinoma-20261124/eclat-1129",
            observed_at_jst="2026-11-24T09:05:00.000+09:00",
            observed_unit_id=ECLAT_ID,
            observed_property_name="Eclat [5BR / 16 guests]",
            arrival_date="2026-11-29",
            checkout_date="2026-11-30",
            nights=1,
            adults=10,
            children=0,
            currency="JPY",
            availability_status="A",
            gross_stay_total_jpy=82300,
            accommodation_subtotal_jpy=57000,  # Explicitly excludes cleaning -> must NOT deduct again!
            observed_cleaning_jpy=25300,
            cleaning_included_in_gross=True,
            rate_restrictions="1-night min stay",
            cancellation_terms="Moderate",
        ),
    }


class BlockingSource(SourceAdapter):
    def __init__(self, source_id: str, reason: str = "CAPTCHA"):
        self.source_id = source_id
        self.reason = reason
        self.calls = 0

    def supports(self, spec) -> bool:
        return True

    def fetch_quote(self, spec, arrival_date: str) -> RawQuoteObservation:
        self.calls += 1
        raise HardSourceBlockError(self.reason, f"Blocked with {self.reason}")


class AcceptanceSimulationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "state.db"
        self.store = DurableStore(self.db_path)
        self.backend = InMemoryWorkbookBackend(start_date="2026-11-25", horizon_days=365)
        self.tok_specs = tokinoma_competitors()
        self.eclat = self.tok_specs[0]
        self.backend.register_competitor_formula(
            cal_row=self.eclat.cal_row,
            rq_row=self.eclat.rq_row,
            target_guests=self.eclat.target_adults,
            comp_base=self.eclat.comp_rate_base,
            extra_fee=self.eclat.extra_guest_fee_jpy,
        )
        # Seed unrelated canary cell (Snow Garden row 6 col G) and prior note on Eclat col H
        self.backend.rq_cells[(6, 7)] = (29000, "UNRELATED CANARY NOTE")
        self.backend.rq_cells[(5, 8)] = (49000, "Prior 2026-11-23 observation: raw 49000")
        # Seed existing canonical Comp_Avail rows 583..587 for Eclat
        for idx, d in enumerate(["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"], start=583):
            self.backend.comp_avail_rows[idx] = [
                "TOKINOMA", 1, ECLAT_ID, d, "A", "2026-11-23T06:50:00.000+09:00"
            ]

    def tearDown(self) -> None:
        self.store.close()
        self.tmp.cleanup()

    def test_01_live_workbook_guard(self) -> None:
        with self.assertRaises(PermissionError):
            GSheetsCLIBackend(LIVE_WORKBOOK_ID, allow_live_writes=False)

    def test_02_five_date_tokinoma_replay_and_day_lookup(self) -> None:
        adapter = ManualIntakeAdapter(_make_eclat_five_dates())
        engine = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"manual_intake": adapter},
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW,
        )
        dates = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]
        summary = engine.sync_competitor(self.eclat, dates, next_competitor=self.tok_specs[1].name)

        self.assertEqual(summary.verified_count, 5)
        self.assertEqual(summary.failed_count, 0)
        self.assertEqual(summary.available_count, 4)
        self.assertEqual(summary.unavailable_count, 1)

        # Verify RQ_Comp exact unnormalized raw values & Calendar normalized values (applied ONCE!)
        self.assertEqual(self.backend.get_rq_cell(5, "G")[0], "NA")
        self.assertEqual(self.backend.get_calendar_cell(5, "G"), "NA")

        self.assertEqual(self.backend.get_rq_cell(5, "H")[0], 51000)
        self.assertEqual(self.backend.get_calendar_cell(5, "H"), 45000)  # 51000 + (10-13)*2000
        # Verify prior note on col H was preserved!
        self.assertIn("Prior 2026-11-23 observation: raw 49000", self.backend.get_rq_cell(5, "H")[1])

        self.assertEqual(self.backend.get_rq_cell(5, "I")[0], 56000)
        self.assertEqual(self.backend.get_calendar_cell(5, "I"), 50000)

        self.assertEqual(self.backend.get_rq_cell(5, "J")[0], 57000)  # 2-night min stay normalized once
        self.assertEqual(self.backend.get_calendar_cell(5, "J"), 51000)

        self.assertEqual(self.backend.get_rq_cell(5, "K")[0], 57000)  # Accommodation subtotal NOT deducted twice!
        self.assertEqual(self.backend.get_calendar_cell(5, "K"), 51000)

        # Verify Comp_Avail updated canonical rows 583..587 IN PLACE (zero duplicate rows!)
        all_eclat_ca = self.backend.read_comp_avail_all_for_id(ECLAT_ID)
        self.assertEqual(len(all_eclat_ca), 5)
        self.assertEqual(self.backend.get_comp_avail_row(583)[4], "X")
        self.assertEqual(self.backend.get_comp_avail_row(584)[4], "A")

        # Verify unrelated canary cell completely untouched!
        self.assertEqual(self.backend.get_rq_cell(6, "G"), (29000, "UNRELATED CANARY NOTE"))

        # Verify instant JST Day Lookup
        day_view = lookup_day(self.store, "TOKINOMA", "2026-11-28", self.tok_specs, as_of=FIXED_NOW)
        self.assertEqual(day_view["best_verified_rate_jpy"], 51000)
        self.assertEqual(day_view["shortest_eligible_stay_nights"], 2)
        self.assertEqual(day_view["comparable_sample_size"], 1)
        self.assertEqual(day_view["availability_summary"]["A_available"], 1)

    def test_03_crash_and_resume_zero_duplicates(self) -> None:
        adapter = ManualIntakeAdapter(_make_eclat_five_dates())
        engine1 = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"manual_intake": adapter},
            worker_id="worker-crash-1",
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW,
        )
        dates = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]
        with self.assertRaises(RuntimeError):
            engine1.sync_competitor(self.eclat, dates, crash_after_n_dates=2)

        self.assertEqual(self.backend.write_call_count, 2)

        # Restart new worker -> must skip first 2 verified dates and resume cleanly at date #3 (11-27)!
        engine2 = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"manual_intake": adapter},
            worker_id="worker-resume-2",
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW + timedelta(minutes=2),
        )
        resumed = engine2.sync_competitor(self.eclat, dates)
        self.assertEqual(resumed.skipped_fresh_count, 2)
        self.assertEqual(resumed.verified_count, 3)
        self.assertEqual(self.backend.write_call_count, 5)  # Exact 5 writes total across crash + resume!
        for d in dates:
            self.assertEqual(self.store.history_count(ECLAT_ID, d), 1)

    def test_04_source_block_no_bypass_and_authorized_fallback(self) -> None:
        # 4a: Automated browser refuses Airbnb & Booking by default!
        browser = AuthorizedBrowserAdapter(explicitly_authorized_domains={"direct-partner.example.jp"})
        with self.assertRaises(HardSourceBlockError) as ctx:
            browser.assert_domain_authorized("https://www.airbnb.com/rooms/1578736845458984149")
        self.assertEqual(ctx.exception.reason, "ACCESS_DENIED")
        with self.assertRaises(HardSourceBlockError):
            browser.assert_domain_authorized("https://www.booking.com/hotel/jp/tokinoma.html")

        # 4b: Primary source hits CAPTCHA -> trips circuit breaker, NEVER retries bypass,
        # falls back ONLY to authorized alternate source for Randor Susukino!
        randor = sample_special_competitors()[1]  # primary='rakuten_api', alternate=('manual_intake',)
        self.backend.register_competitor_formula(
            cal_row=randor.cal_row, rq_row=randor.rq_row, target_guests=7, comp_base=None, extra_fee=None, is_hotel=True
        )
        blocker = BlockingSource("rakuten_api", reason="CAPTCHA")
        alt_obs = RawQuoteObservation(
            source_id="manual_intake",
            source_ref="intake://randor-alt/1126",
            observed_at_jst="2026-11-24T09:10:00.000+09:00",
            observed_unit_id="446085203",  # Exact approved Booking room alias for rakuten:172766:1fff!
            observed_property_name=randor.name,
            arrival_date="2026-11-26",
            checkout_date="2026-11-27",
            nights=1,
            adults=7,
            children=0,
            currency="JPY",
            availability_status="A",
            gross_stay_total_jpy=26500,
            cleaning_included_in_gross=False,
        )
        alt_adapter = ManualIntakeAdapter({("446085203", "2026-11-26"): alt_obs, (randor.price_identity, "2026-11-26"): alt_obs})
        engine = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"rakuten_api": blocker, "manual_intake": alt_adapter},
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW,
        )
        res = engine.sync_competitor(randor, ["2026-11-26"])
        self.assertEqual(blocker.calls, 1)  # Stopped immediately on first CAPTCHA; zero retry/bypass!
        self.assertEqual(self.store.get_source_breaker("rakuten_api")["state"], "BLOCKED")
        self.assertEqual(res.verified_count, 1)
        self.assertEqual(res.outcomes[0].source_id, "manual_intake")
        self.assertEqual(self.backend.get_rq_cell(randor.rq_row, "H")[0], 26500)

        # 4c: If no alternate exists, retains last verified result without corrupting data
        eclat_blocked = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"manual_intake": BlockingSource("manual_intake", reason="ACCESS_DENIED")},
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW,
        )
        res2 = eclat_blocked.sync_competitor(self.eclat, ["2026-11-26"])
        self.assertEqual(res2.skipped_blocked_count, 1)
        self.assertEqual(self.backend.get_rq_cell(5, "H")[0], 49000)  # Last verified value preserved!

    def test_05_sheets_timeout_reconcile_both_committed_and_uncommitted(self) -> None:
        adapter = ManualIntakeAdapter(_make_eclat_five_dates())
        engine = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"manual_intake": adapter},
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW,
        )
        # Case A: Timeout AFTER commit -> read-back finds write already landed -> ZERO retry!
        self.backend.fail_next_write_mode = "timeout_after_commit"
        out_a = engine.sync_single_date(self.eclat, "2026-11-26", "RUN-TO-A", [])
        self.assertEqual(out_a.status, "reconciled_after_timeout")
        self.assertEqual(self.backend.write_call_count, 1)  # Only 1 write occurred!
        self.assertEqual(self.store.history_count(ECLAT_ID, "2026-11-26"), 1)

        # Case B: Timeout BEFORE commit -> read-back sees old value -> cleanly retries once!
        self.backend.fail_next_write_mode = "timeout_before_commit"
        out_b = engine.sync_single_date(self.eclat, "2026-11-27", "RUN-TO-B", [])
        self.assertEqual(out_b.status, "verified")
        self.assertEqual(self.backend.write_call_count, 3)  # 1 failed before commit + 1 succeeded = 2 calls for 11-27
        self.assertEqual(self.backend.get_rq_cell(5, "I")[0], 56000)
        self.assertEqual(len(self.backend.read_comp_avail_all_for_id(ECLAT_ID)), 5)  # Zero dup Comp_Avail rows!

    def test_06_midnight_jst_rollover_dynamic_column_resolution(self) -> None:
        adapter = ManualIntakeAdapter(_make_eclat_five_dates())
        engine = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"manual_intake": adapter},
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW,
        )
        # Write 2026-11-26 BEFORE midnight roll -> lands in col H (col 8)
        out1 = engine.sync_single_date(self.eclat, "2026-11-26", "RUN-ROLL", [])
        self.assertEqual(out1.rq_cell, "RQ_Comp!H5")

        # Midnight JST roll happens! Window shifts left by 1 day (2026-11-26 moves H -> G, 2026-11-27 moves I -> H!)
        self.backend.roll_midnight_jst(1)
        self.assertEqual(self.backend.get_rq_cell(5, "G")[0], 51000)  # Shifted 11-26 now in G5!

        # Next date 2026-11-27 MUST dynamically resolve to col H (NOT hard-coded col I!)
        out2 = engine.sync_single_date(self.eclat, "2026-11-27", "RUN-ROLL", [])
        self.assertEqual(out2.status, "verified")
        self.assertEqual(out2.rq_cell, "RQ_Comp!H5")
        self.assertEqual(self.backend.get_rq_cell(5, "H")[0], 56000)
        # Col I (now 2026-11-28) remains untouched!
        self.assertEqual(self.backend.get_rq_cell(5, "I")[0], "")
        # Unrelated Snow Garden row 6 was archived with 2026-11-25, not corrupted
        self.assertEqual(self.backend.rq_archived_cols[0][0], "2026-11-25")

    def test_07_wrong_room_and_unavailable_never_unknown_as_occupancy(self) -> None:
        bad_records = {
            # Wrong room / neighbouring apartment ID
            (ECLAT_ID, "2026-11-26"): RawQuoteObservation(
                source_id="manual_intake",
                source_ref="intake://bad-room",
                observed_at_jst="2026-11-24T09:15:00.000+09:00",
                observed_unit_id="9999999999999999",  # Neighbouring unit!
                observed_property_name="Neighbour Villa",
                arrival_date="2026-11-26",
                checkout_date="2026-11-27",
                nights=1,
                adults=10,
                children=0,
                currency="JPY",
                availability_status="A",
                gross_stay_total_jpy=99000,
                cleaning_included_in_gross=True,
            ),
            # Parent property fallback (must be rejected as U!)
            (ECLAT_ID, "2026-11-27"): RawQuoteObservation(
                source_id="manual_intake",
                source_ref="intake://parent-fallback",
                observed_at_jst="2026-11-24T09:16:00.000+09:00",
                observed_unit_id=ECLAT_ID,
                observed_property_name="Parent Building",
                arrival_date="2026-11-27",
                checkout_date="2026-11-28",
                nights=1,
                adults=10,
                children=0,
                currency="JPY",
                availability_status="A",
                gross_stay_total_jpy=88000,
                cleaning_included_in_gross=True,
                is_parent_fallback=True,
            ),
            # Checkout-only (CI)
            (ECLAT_ID, "2026-11-28"): RawQuoteObservation(
                source_id="manual_intake",
                source_ref="intake://ci-date",
                observed_at_jst="2026-11-24T09:17:00.000+09:00",
                observed_unit_id=ECLAT_ID,
                observed_property_name="Eclat",
                arrival_date="2026-11-28",
                checkout_date=None,
                nights=None,
                adults=10,
                children=0,
                currency="JPY",
                availability_status="CI",
            ),
            # Confirmed available (A) but unreliable price -> records A & NR separately!
            (ECLAT_ID, "2026-11-29"): RawQuoteObservation(
                source_id="manual_intake",
                source_ref="intake://unreliable-price",
                observed_at_jst="2026-11-24T09:18:00.000+09:00",
                observed_unit_id=ECLAT_ID,
                observed_property_name="Eclat",
                arrival_date="2026-11-29",
                checkout_date="2026-11-30",
                nights=1,
                adults=10,
                children=0,
                currency="JPY",
                availability_status="A",
                gross_stay_total_jpy=75000,
                cleaning_included_in_gross=None,  # Unconfirmed fee inclusion!
            ),
            # Explicitly unavailable (X)
            (ECLAT_ID, "2026-11-25"): _make_eclat_five_dates()[(ECLAT_ID, "2026-11-25")],
        }
        engine = CompetitorSyncEngine(
            store=self.store,
            backend=self.backend,
            sources={"manual_intake": ManualIntakeAdapter(bad_records)},
            sleep_fn=lambda _: None,
            clock_fn=lambda: FIXED_NOW,
        )
        res = engine.sync_competitor(
            self.eclat, ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]
        )
        self.assertEqual(res.verified_count, 5)
        # Wrong room & parent fallback became U (blank in RQ_Comp, 'U' in Comp_Avail — NEVER 'X'!)
        self.assertEqual(self.backend.get_comp_avail_row(584)[4], "U")
        self.assertEqual(self.backend.get_rq_cell(5, "H")[0], "")
        self.assertEqual(self.backend.get_comp_avail_row(585)[4], "U")
        self.assertEqual(self.backend.get_rq_cell(5, "I")[0], "")
        # Checkout-only became CI (blank in RQ_Comp so Calendar doesn't emit REVIEW: raw quote!)
        self.assertEqual(self.backend.get_comp_avail_row(586)[4], "CI")
        self.assertEqual(self.backend.get_calendar_cell(5, "J"), "")
        # Confirmed A with unreliable price recorded A in Comp_Avail and NR in RQ_Comp!
        self.assertEqual(self.backend.get_comp_avail_row(587)[4], "A")
        self.assertEqual(self.backend.get_rq_cell(5, "K")[0], "NR")

        # Verify Heatmap denominator math: 5 dates = 1 X, 1 A, 1 CI, 2 U -> X/(A+X) = 1/2 = 0.50!
        # U and CI MUST be excluded from denominator!
        latest = resolve_latest_statuses(self.backend.read_comp_avail_all_for_id(ECLAT_ID))
        proxy, counts = compute_expected_period_proxy(
            ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"], latest
        )
        self.assertEqual(counts, {"A": 1, "X": 1, "CI": 1, "U": 2})
        self.assertAlmostEqual(proxy, 0.5)

    def test_08_relevance_scoring_and_shadow_promotion(self) -> None:
        score, _ = compute_relevance_score(
            RelevanceInputs(
                location=90, capacity=95, bedrooms=100, property_type=100,
                amenities=85, price_segment=80, exact_unit_coverage=95, source_reliability=90,
            )
        )
        self.assertGreaterEqual(score, 90.0)

        # Peak-date unavailability alone MUST NOT trigger replacement!
        flag_peak, reason_peak = evaluate_replacement_flag(
            score=78.0, signals=HealthSignals(peak_only_unavailable=True, unusable_u_ratio_60d=0.05)
        )
        self.assertFalse(flag_peak)
        self.assertEqual(reason_peak, "healthy_peak_demand_unavailability_only")

        # Temporary source outage MUST NOT trigger replacement!
        flag_outage, _ = evaluate_replacement_flag(
            score=40.0, signals=HealthSignals(temporary_source_outage=True, unusable_u_ratio_60d=0.9)
        )
        self.assertFalse(flag_outage)

        # Delisted unit MUST flag
        flag_delist, reason_delist = evaluate_replacement_flag(score=80.0, signals=HealthSignals(is_delisted=True))
        self.assertTrue(flag_delist)
        self.assertEqual(reason_delist, "delisted_unit")

        # Shadow observations & opt-in promotion preserve distinct IDs (never merge history!)
        for i in range(30):
            record_shadow_observation(
                self.store, "cand-furano-99", ECLAT_ID, "TOKINOMA", f"2026-12-{(i%28)+1:02d}",
                "A", 52000, "2026-11-24T09:00:00+09:00", f"hash-{i}"
            )
        # Default policy: awaits owner approval
        res_default = evaluate_promotion(
            self.store, "cand-furano-99", ECLAT_ID, 88.0, 62.0, True, AutoPromotionPolicy(enabled=False), now=FIXED_NOW
        )
        self.assertEqual(res_default["decision"], "AWAITING_OWNER_APPROVAL")

        # Opt-in policy satisfied: promotes cleanly with rollback pointer and zero history merge
        res_auto = evaluate_promotion(
            self.store, "cand-furano-99", ECLAT_ID, 88.0, 62.0, True, AutoPromotionPolicy(enabled=True), now=FIXED_NOW
        )
        self.assertEqual(res_auto["decision"], "PROMOTE_AUTO_OPT_IN")
        self.assertEqual(res_auto["rollback_to_id"], ECLAT_ID)
        self.assertFalse(res_auto["history_merged"])

    def test_09_scheduler_queue_and_cost_model(self) -> None:
        dates = rolling_365_dates_jst(as_of=FIXED_NOW)
        self.assertEqual(len(dates), 365)
        self.assertEqual(dates[0], "2026-11-25")
        self.assertEqual(dates[-1], "2027-11-24")

        mixed = sample_special_competitors() + tokinoma_competitors()
        ordered = order_competitor_queue(mixed)
        self.assertEqual([s.group_unit for s in ordered[:5]], ["TOKINOMA"] * 5)

        est = estimate_volume_and_cost(competitor_count=49, rakuten_api_count=2)
        self.assertEqual(est["backfill_total_observations"], 17885)
        self.assertEqual(est["tokinoma_backfill_observations"], 1825)
        self.assertLess(est["gcp_infra_estimate_usd_per_month"]["total_gcp_usd"], 20.0)


if __name__ == "__main__":
    unittest.main()
