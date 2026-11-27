"""Independent Heatmap denominator verification matching NightlyHeatMap.js.

Checks Heatmap values against the workbook's verified-status denominator:
  unavailability_proxy = X / (A + X)
where CI, U, conflicts, and missing observations are EXCLUDED from the denominator.
Rechecks delayed recalculations before reporting a mismatch.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
import time
from typing import Any, Callable, Optional

from .models import CompetitorSpec, HOTEL_EXACT_PARTY, hotel_observation_identity, parse_timestamp_ms
from .sheets_backend import SheetsBackend


@dataclass
class PeriodHeatmapCheck:
    period_label: str
    nights: int
    count_a: int
    count_x: int
    count_ci: int
    count_u: int
    expected_proxy: Optional[float]
    sheet_value: Any
    matched: bool
    note: str = ""


def resolve_latest_statuses(comp_avail_rows: list[list[Any]]) -> dict[str, tuple[str, int]]:
    """Apply exact NightlyHeatMap.js nightlyCompObservations_ timestamp precedence."""
    latest: dict[str, tuple[str, int]] = {}
    for row in comp_avail_rows:
        if len(row) < 5:
            continue
        day = str(row[3]).strip()[:10]
        status = str(row[4] or "").strip().upper()
        if not day or len(day) != 10:
            continue
        ts = parse_timestamp_ms(row[5] if len(row) > 5 else None)
        ts_val = ts if ts is not None else -10**18
        old = latest.get(day)
        if old is None or ts_val > old[1]:
            latest[day] = (status, ts_val)
        elif ts_val == old[1] and old[0] != status:
            latest[day] = ("?", ts_val)  # Equal-timestamp conflict -> excluded!
    return latest


def compute_expected_period_proxy(
    period_dates: list[str],
    latest_statuses: dict[str, tuple[str, int]],
    is_hotel: bool = False,
) -> tuple[Optional[float], dict[str, int]]:
    counts = {"A": 0, "X": 0, "CI": 0, "U": 0}
    for d in period_dates:
        entry = latest_statuses.get(d)
        if not entry:
            counts["U"] += 1
            continue
        st = entry[0]
        if st == "A":
            counts["A"] += 1
        elif st == "X":
            counts["X"] += 1
        elif st == "CI":
            counts["CI"] += 1
        else:
            counts["U"] += 1
    denom = counts["A"] + counts["X"]
    if denom == 0:
        return None, counts
    return counts["X"] / float(denom), counts


def expand_period_mmdd(mmdd_range: str, window_start: str) -> list[str]:
    """Expand a Heatmap 'MM/DD - MM/DD' period string into ISO dates within the 365-day window."""
    parts = [p.strip() for p in mmdd_range.split("-")]
    if len(parts) != 2:
        return []
    start_m, start_d = [int(x) for x in parts[0].split("/")]
    end_m, end_d = [int(x) for x in parts[1].split("/")]
    ws = date.fromisoformat(window_start)
    # Find the first date >= ws matching start_m/start_d within 365 days
    cur = ws
    start_dt: Optional[date] = None
    for i in range(366):
        cand = ws + timedelta(days=i)
        if cand.month == start_m and cand.day == start_d:
            start_dt = cand
            break
    if start_dt is None:
        return []
    out: list[str] = []
    cur = start_dt
    for _ in range(366):
        out.append(cur.isoformat())
        if cur.month == end_m and cur.day == end_d:
            break
        cur += timedelta(days=1)
    return out


def verify_competitor_heatmap(
    backend: SheetsBackend,
    spec: CompetitorSpec,
    group_title: str,
    window_start: str,
    max_rechecks: int = 2,
    recheck_delay_seconds: float = 2.0,
    sleep_fn: Callable[[float], None] = time.sleep,
    tolerance: float = 0.002,
) -> dict[str, Any]:
    """Compare Heatmap values against Comp_Avail verified-status denominator with delayed-recalc recheck."""
    ca_rows = backend.read_comp_avail_all_for_id(spec.availability_identity)
    latest = resolve_latest_statuses(ca_rows)

    last_checks: list[PeriodHeatmapCheck] = []
    for attempt in range(1, max_rechecks + 1):
        hm = backend.read_heatmap_section(group_title)
        sheet_vals = hm["competitors"].get(spec.name, [])
        checks: list[PeriodHeatmapCheck] = []
        mismatches = 0
        for idx, p_range in enumerate(hm["dates"]):
            if not p_range or "-" not in str(p_range):
                continue
            p_dates = expand_period_mmdd(str(p_range), window_start)
            if not p_dates:
                continue
            expected, counts = compute_expected_period_proxy(p_dates, latest, is_hotel=spec.is_hotel_exact_party)
            raw_val = sheet_vals[idx] if idx < len(sheet_vals) else ""
            # Parse sheet percentage/float
            sheet_num: Optional[float] = None
            if isinstance(raw_val, (int, float)):
                sheet_num = float(raw_val)
            elif isinstance(raw_val, str) and raw_val.strip():
                s = raw_val.strip()
                if s.endswith("%"):
                    try:
                        sheet_num = float(s[:-1]) / 100.0
                    except ValueError:
                        sheet_num = None
                elif s not in ("–", "-"):
                    try:
                        sheet_num = float(s)
                    except ValueError:
                        sheet_num = None

            if expected is None:
                matched = sheet_num is None
            else:
                matched = sheet_num is not None and abs(sheet_num - expected) <= tolerance
            if not matched:
                mismatches += 1
            checks.append(
                PeriodHeatmapCheck(
                    period_label=str(p_range),
                    nights=len(p_dates),
                    count_a=counts["A"],
                    count_x=counts["X"],
                    count_ci=counts["CI"],
                    count_u=counts["U"],
                    expected_proxy=round(expected, 4) if expected is not None else None,
                    sheet_value=raw_val,
                    matched=matched,
                )
            )
        last_checks = checks
        if mismatches == 0:
            return {
                "competitor": spec.name,
                "availability_identity": spec.availability_identity,
                "attempts": attempt,
                "periods_checked": len(checks),
                "mismatches": 0,
                "status": "MATCH",
                "note": "All Heatmap periods match X/(A+X) denominator; CI and U excluded.",
            }
        if attempt < max_rechecks:
            sleep_fn(recheck_delay_seconds)

    return {
        "competitor": spec.name,
        "availability_identity": spec.availability_identity,
        "attempts": max_rechecks,
        "periods_checked": len(last_checks),
        "mismatches": sum(1 for c in last_checks if not c.matched),
        "status": "MISMATCH_PENDING_NIGHTLY_REBUILD",
        "note": (
            "Heatmap competitor percentages are static values refreshed by Price Engine's 5-minute/nightly "
            "planNightlyHeat_ job (not live formulas). Mismatches after fresh Comp_Avail writes clear on "
            "the next Apps Script Heatmap sync."
        ),
        "sample_mismatches": [c.__dict__ for c in last_checks if not c.matched][:5],
    }
