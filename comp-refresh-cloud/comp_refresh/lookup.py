"""Instant JST Day Lookup over durable observation history (outside the rolling grid).

Returns for any arrival date in the next 365 days JST:
- Best verified normalized rate & competitor median
- Availability counts (A / X / CI / U) and unavailability proxy (explicitly NOT own occupancy)
- Shortest eligible stay length
- Comparable sample size
- Sources and freshness as of JST (last checked timestamp, age in hours, missing/stale flags)
"""
from __future__ import annotations

from datetime import datetime
from statistics import median
from typing import Any, Optional

from .models import CompetitorSpec, JST, now_jst, to_jst_iso
from .scheduler import tier_for_days_out
from .store import DurableStore


def lookup_day(
    store: DurableStore,
    group_unit: str,
    arrival_date: str,
    group_specs: list[CompetitorSpec],
    as_of: Optional[datetime] = None,
) -> dict[str, Any]:
    now = (as_of or now_jst()).astimezone(JST)
    latest_rows = store.latest_observations_for_group_date(group_unit, arrival_date)
    by_id = {r["availability_identity"]: r for r in latest_rows}

    from datetime import date
    days_out = (date.fromisoformat(arrival_date) - now.date()).days
    tier = tier_for_days_out(max(1, days_out))
    stale_threshold_hours = tier.interval_days * 24.0

    verified_cal_rates: list[int] = []
    shortest_stays: list[int] = []
    sources_used: set[str] = set()
    status_counts = {"A": 0, "X": 0, "CI": 0, "U": 0, "MISSING": 0}
    stale_units: list[str] = []
    missing_units: list[str] = []
    per_competitor: list[dict[str, Any]] = []
    latest_ts: Optional[datetime] = None
    oldest_ts: Optional[datetime] = None

    for spec in group_specs:
        row = by_id.get(spec.availability_identity)
        if not row:
            status_counts["MISSING"] += 1
            missing_units.append(spec.name)
            per_competitor.append(
                {
                    "competitor": spec.name,
                    "availability_status": "MISSING",
                    "price_reliability": "missing",
                    "raw_nightly_jpy": None,
                    "normalized_calendar_jpy": None,
                    "shortest_stay": None,
                    "source": None,
                    "last_checked_jst": None,
                    "age_hours": None,
                    "is_stale": True,
                }
            )
            continue

        obs_dt = datetime.fromisoformat(row["observed_at_jst"]).astimezone(JST)
        age_hours = round((now - obs_dt).total_seconds() / 3600.0, 2)
        is_stale = age_hours > stale_threshold_hours
        if is_stale:
            stale_units.append(spec.name)
        if latest_ts is None or obs_dt > latest_ts:
            latest_ts = obs_dt
        if oldest_ts is None or obs_dt < oldest_ts:
            oldest_ts = obs_dt

        st = row["availability_status"]
        status_counts[st] = status_counts.get(st, 0) + 1
        sources_used.add(row["source_id"])

        if st == "A" and row["price_reliability"] == "verified" and row["expected_calendar_jpy"]:
            verified_cal_rates.append(int(row["expected_calendar_jpy"]))
            if row["nights"]:
                shortest_stays.append(int(row["nights"]))

        per_competitor.append(
            {
                "competitor": spec.name,
                "availability_status": st,
                "price_reliability": row["price_reliability"],
                "raw_nightly_jpy": row["raw_nightly_jpy"],
                "normalized_calendar_jpy": row["expected_calendar_jpy"],
                "shortest_stay": row["nights"],
                "source": row["source_id"],
                "last_checked_jst": row["observed_at_jst"],
                "age_hours": age_hours,
                "is_stale": is_stale,
            }
        )

    known_ax = status_counts["A"] + status_counts["X"]
    unavail_proxy = round(status_counts["X"] / known_ax, 4) if known_ax > 0 else None

    return {
        "as_of_jst": to_jst_iso(now),
        "group_unit": group_unit,
        "arrival_date": arrival_date,
        "days_until_arrival_jst": days_out,
        "cadence_tier": tier.name,
        "best_verified_rate_jpy": min(verified_cal_rates) if verified_cal_rates else None,
        "competitor_median_jpy": round(median(verified_cal_rates)) if verified_cal_rates else None,
        "shortest_eligible_stay_nights": min(shortest_stays) if shortest_stays else None,
        "comparable_sample_size": len(verified_cal_rates),
        "total_competitors_in_group": len(group_specs),
        "availability_summary": {
            "A_available": status_counts["A"],
            "X_unavailable_proxy": status_counts["X"],
            "CI_checkout_only": status_counts["CI"],
            "U_unknown": status_counts["U"],
            "missing": status_counts["MISSING"],
            "competitor_unavailability_proxy": unavail_proxy,
            "proxy_caveat": "Competitor X/(A+X) is an unavailability proxy, NOT confirmed booked occupancy. Use Beds24 booking records for own occupancy.",
        },
        "sources": sorted(sources_used),
        "freshness": {
            "newest_check_jst": to_jst_iso(latest_ts) if latest_ts else None,
            "oldest_check_jst": to_jst_iso(oldest_ts) if oldest_ts else None,
            "stale_threshold_hours": stale_threshold_hours,
            "stale_competitors": stale_units,
            "missing_competitors": missing_units,
        },
        "competitors": per_competitor,
    }
