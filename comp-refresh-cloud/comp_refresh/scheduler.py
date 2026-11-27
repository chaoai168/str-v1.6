"""365-day JST rolling scheduler, Tokinoma-first queue, and volume/quota/cost estimator."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Optional

from .models import CompetitorSpec, JST, now_jst


@dataclass(frozen=True)
class CadenceTier:
    name: str
    min_days_out: int
    max_days_out: int
    interval_days: int


DEFAULT_CADENCE_TIERS: tuple[CadenceTier, ...] = (
    CadenceTier("days_1_30", 1, 30, 1),
    CadenceTier("days_31_90", 31, 90, 3),
    CadenceTier("days_91_180", 91, 180, 7),
    CadenceTier("days_181_365", 181, 365, 14),
)


def rolling_365_dates_jst(as_of: Optional[datetime] = None, horizon: int = 365) -> list[str]:
    """Next 365 arrival dates in Japan time, starting tomorrow JST."""
    now = (as_of or now_jst()).astimezone(JST)
    tomorrow = now.date() + timedelta(days=1)
    return [(tomorrow + timedelta(days=i)).isoformat() for i in range(horizon)]


def tier_for_days_out(days_out: int, tiers: tuple[CadenceTier, ...] = DEFAULT_CADENCE_TIERS) -> CadenceTier:
    for t in tiers:
        if t.min_days_out <= days_out <= t.max_days_out:
            return t
    return tiers[-1]


def order_competitor_queue(specs: list[CompetitorSpec]) -> list[CompetitorSpec]:
    """Backfill Tokinoma's competitors first, one competitor at a time, then workbook order."""
    tok = [s for s in specs if s.group_unit.upper() == "TOKINOMA"]
    rest = [s for s in specs if s.group_unit.upper() != "TOKINOMA"]
    return tok + rest


def select_due_dates(
    arrival_dates: list[str],
    last_verified_by_date: dict[str, Optional[datetime]],
    as_of: Optional[datetime] = None,
    priority_dates: Optional[set[str]] = None,
    peak_dates: Optional[set[str]] = None,
    tiers: tuple[CadenceTier, ...] = DEFAULT_CADENCE_TIERS,
) -> list[str]:
    """Return due dates sorted by: ad-hoc owner priority -> peak & missing -> staleness ratio."""
    now = (as_of or now_jst()).astimezone(JST)
    today = now.date()
    prio = priority_dates or set()
    peak = peak_dates or set()
    due: list[tuple[tuple[int, int, float, str], str]] = []

    for iso in arrival_dates:
        d = date.fromisoformat(iso)
        days_out = (d - today).days
        if days_out < 1:
            continue
        tier = tier_for_days_out(days_out, tiers)
        last_v = last_verified_by_date.get(iso)
        is_prio = iso in prio
        is_peak = iso in peak
        if last_v is None:
            is_due = True
            staleness_ratio = 999.0
        else:
            age_days = (now - last_v.astimezone(JST)).total_seconds() / 86400.0
            staleness_ratio = age_days / float(tier.interval_days)
            is_due = is_prio or age_days >= (tier.interval_days - 0.15)
        if is_due:
            sort_key = (
                0 if is_prio else 1,
                0 if is_peak else 1,
                -staleness_ratio,
                iso,
            )
            due.append((sort_key, iso))

    due.sort(key=lambda x: x[0])
    return [iso for _, iso in due]


def estimate_volume_and_cost(
    competitor_count: int = 49,
    rakuten_api_count: int = 2,
    tiers: tuple[CadenceTier, ...] = DEFAULT_CADENCE_TIERS,
) -> dict[str, Any]:
    """Calculate exact backfill volume, steady-state daily/monthly volume, Sheets quota & GCP cost."""
    daily_per_comp = 0.0
    tier_breakdown = []
    for t in tiers:
        span = t.max_days_out - t.min_days_out + 1
        per_day = span / float(t.interval_days)
        daily_per_comp += per_day
        tier_breakdown.append(
            {
                "tier": t.name,
                "days_covered": span,
                "interval_days": t.interval_days,
                "obs_per_comp_per_day": round(per_day, 2),
                "total_obs_per_day": round(per_day * competitor_count, 1),
            }
        )

    backfill_total = competitor_count * 365
    tokinoma_backfill = 5 * 365
    steady_daily = daily_per_comp * competitor_count
    steady_monthly = steady_daily * 30.0

    # Sheets API v4: 1 date = 1 resolve read + 1 atomic batchUpdate + 1 readback (<=3 calls/date; 1 write/date)
    # Staying at <=40 writes/min (safely below 60 writes/min/user quota)
    sheets_writes_per_day = round(steady_daily)
    serial_minutes_per_day = round(sheets_writes_per_day / 40.0, 1)
    sheets_reads_per_day = sheets_writes_per_day * 2

    # GCP infra monthly estimates (asia-northeast1 Tokyo)
    cloud_run_monthly_usd = round(max(1.5, (serial_minutes_per_day * 30 / 60.0) * 0.06), 2)
    firestore_writes_monthly = steady_monthly * 3  # checkpoint + history + index
    firestore_reads_monthly = steady_monthly * 4
    firestore_monthly_usd = round(
        (firestore_writes_monthly / 100_000) * 0.18 + (firestore_reads_monthly / 100_000) * 0.06 + 0.18, 2
    )
    scheduler_monthly_usd = 0.00  # First 3 Cloud Scheduler jobs free ($0.10/job beyond 3)
    logging_secrets_usd = 1.50
    gemini_optional_usd = 1.00  # Gemini Flash for occasional unstructured evidence & candidate scoring
    gcp_total_usd = round(
        cloud_run_monthly_usd + firestore_monthly_usd + scheduler_monthly_usd + logging_secrets_usd + gemini_optional_usd,
        2,
    )

    return {
        "competitor_count": competitor_count,
        "rakuten_api_competitors": rakuten_api_count,
        "non_api_competitors": competitor_count - rakuten_api_count,
        "backfill_total_observations": backfill_total,
        "tokinoma_backfill_observations": tokinoma_backfill,
        "steady_state_obs_per_comp_per_day": round(daily_per_comp, 2),
        "steady_state_obs_per_day": round(steady_daily, 1),
        "steady_state_obs_per_month": round(steady_monthly),
        "tier_breakdown": tier_breakdown,
        "sheets_quota": {
            "writes_per_day": sheets_writes_per_day,
            "reads_per_day": sheets_reads_per_day,
            "google_limit_writes_per_min_per_user": 60,
            "target_paced_writes_per_min": 40,
            "estimated_serial_write_minutes_per_day": serial_minutes_per_day,
        },
        "rakuten_api_quota": {
            "competitors": rakuten_api_count,
            "calls_per_day": round(daily_per_comp * rakuten_api_count, 1),
            "cost_usd_per_month": 0.0,
        },
        "gcp_infra_estimate_usd_per_month": {
            "cloud_run_jobs": cloud_run_monthly_usd,
            "firestore": firestore_monthly_usd,
            "cloud_scheduler": scheduler_monthly_usd,
            "logging_and_secret_manager": logging_secrets_usd,
            "optional_gemini_flash": gemini_optional_usd,
            "total_gcp_usd": gcp_total_usd,
        },
    }
