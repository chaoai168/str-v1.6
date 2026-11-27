"""Competitor relevance scoring, delisting/unusable detection, shadow testing & opt-in promotion.

Rules enforced:
- Weighted 0-100 score across: location, capacity, bedrooms, property type, amenities,
  price segment, exact-unit coverage, source reliability.
- NEVER flags replacement solely due to peak-date X unavailability or temporary source outages.
- Shadow candidates run in parallel as observations only (never written to live RQ_Comp/Heatmap).
- Promotion requires explicit approval by default, or opt-in automatic promotion from an
  owner-approved pool with minimum coverage, minimum shadow days, rollback pointer, and
  strict ID isolation (never merges replacement's history into the old unit's record).
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from datetime import datetime
import json
from typing import Any, Optional

from .models import now_jst, to_jst_iso
from .store import DurableStore


SCORE_WEIGHTS: dict[str, float] = {
    "location": 0.20,
    "capacity": 0.15,
    "bedrooms": 0.15,
    "property_type": 0.10,
    "amenities": 0.10,
    "price_segment": 0.10,
    "exact_unit_coverage": 0.10,
    "source_reliability": 0.10,
}


@dataclass
class RelevanceInputs:
    location: float              # 0..100
    capacity: float              # 0..100
    bedrooms: float              # 0..100
    property_type: float         # 0..100
    amenities: float             # 0..100
    price_segment: float         # 0..100
    exact_unit_coverage: float   # 0..100
    source_reliability: float    # 0..100


@dataclass
class HealthSignals:
    is_delisted: bool = False
    unusable_u_ratio_60d: float = 0.0          # Fraction of U / rejected observations over non-outage checks
    non_outage_windows_checked: int = 0
    peak_only_unavailable: bool = False        # High X on peak dates is normal demand, NOT a replacement reason!
    temporary_source_outage: bool = False      # Source outage is NOT a listing defect!
    sustained_low_score_cycles: int = 0


def compute_relevance_score(inputs: RelevanceInputs) -> tuple[float, dict[str, float]]:
    d = asdict(inputs)
    total = 0.0
    for k, w in SCORE_WEIGHTS.items():
        val = max(0.0, min(100.0, float(d[k])))
        total += val * w
    return round(total, 1), d


def evaluate_replacement_flag(score: float, signals: HealthSignals) -> tuple[bool, str]:
    """Return (should_flag_for_review, reason). Guards against peak-date & outage false positives."""
    if signals.is_delisted:
        return True, "delisted_unit"
    if signals.temporary_source_outage:
        return False, "held_due_to_temporary_source_outage"
    if signals.peak_only_unavailable and signals.unusable_u_ratio_60d < 0.35 and score >= 60.0:
        return False, "healthy_peak_demand_unavailability_only"
    if signals.non_outage_windows_checked >= 3 and signals.unusable_u_ratio_60d >= 0.45:
        return True, f"consistently_unusable_observations ({signals.unusable_u_ratio_60d:.0%} U across {signals.non_outage_windows_checked} windows)"
    if score < 55.0 and signals.sustained_low_score_cycles >= 2:
        return True, f"sustained_loss_of_relevance (score={score:.1f} over {signals.sustained_low_score_cycles} cycles)"
    return False, "active_and_relevant"


@dataclass
class AutoPromotionPolicy:
    enabled: bool = False                 # Default: manual owner approval required!
    require_approved_pool: bool = True
    min_candidate_score: float = 75.0
    min_score_improvement: float = 8.0
    min_shadow_observations: int = 30
    min_usable_coverage_ratio: float = 0.85


def record_shadow_observation(
    store: DurableStore,
    candidate_id: str,
    incumbent_id: str,
    group_unit: str,
    arrival_date: str,
    availability_status: str,
    raw_nightly_jpy: Optional[int],
    observed_at_jst: str,
    evidence_hash: str,
) -> None:
    """Store parallel shadow candidate observation WITHOUT touching live RQ_Comp/Calendar/Heatmap."""
    store.conn.execute(
        """INSERT INTO shadow_observations (
               candidate_id, incumbent_id, group_unit, arrival_date,
               availability_status, raw_nightly_jpy, observed_at_jst, evidence_hash
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            candidate_id,
            incumbent_id,
            group_unit,
            arrival_date,
            availability_status,
            raw_nightly_jpy,
            observed_at_jst,
            evidence_hash,
        ),
    )
    store.conn.commit()


def evaluate_promotion(
    store: DurableStore,
    candidate_id: str,
    incumbent_id: str,
    candidate_score: float,
    incumbent_score: float,
    candidate_in_approved_pool: bool,
    policy: AutoPromotionPolicy,
    owner_approved: bool = False,
    reason: str = "",
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    """Compare shadow candidate vs incumbent and promote (preserving distinct IDs & rollback)."""
    rows = store.conn.execute(
        "SELECT availability_status, raw_nightly_jpy FROM shadow_observations WHERE candidate_id=? AND incumbent_id=?",
        (candidate_id, incumbent_id),
    ).fetchall()
    total = len(rows)
    usable = sum(1 for r in rows if r["availability_status"] in ("A", "X"))
    coverage = (usable / total) if total > 0 else 0.0

    decision = "HOLD"
    why = ""
    if owner_approved:
        decision = "PROMOTE_APPROVED"
        why = f"Owner approved replacement ({reason or 'manual approval'}). History kept strictly separate."
    elif not policy.enabled:
        decision = "AWAITING_OWNER_APPROVAL"
        why = f"Auto-promotion disabled; candidate shadow coverage {coverage:.0%} ({total} obs), score {candidate_score} vs incumbent {incumbent_score}."
    else:
        if policy.require_approved_pool and not candidate_in_approved_pool:
            decision = "HOLD"
            why = "Candidate is not in owner-approved replacement pool."
        elif total < policy.min_shadow_observations:
            decision = "HOLD"
            why = f"Insufficient shadow observations ({total} < {policy.min_shadow_observations})."
        elif coverage < policy.min_usable_coverage_ratio:
            decision = "HOLD"
            why = f"Shadow coverage {coverage:.0%} below minimum {policy.min_usable_coverage_ratio:.0%}."
        elif candidate_score < policy.min_candidate_score or (candidate_score - incumbent_score) < policy.min_score_improvement:
            decision = "HOLD"
            why = f"Score gain insufficient (candidate={candidate_score}, incumbent={incumbent_score})."
        else:
            decision = "PROMOTE_AUTO_OPT_IN"
            why = f"Opt-in pool rule satisfied ({total} shadow obs, {coverage:.0%} coverage, score {candidate_score} vs {incumbent_score})."

    ts_iso = to_jst_iso(now or now_jst())
    if decision in ("PROMOTE_APPROVED", "PROMOTE_AUTO_OPT_IN"):
        if candidate_id == incumbent_id:
            raise ValueError("Candidate and incumbent IDs must remain distinct; never merge history.")
        store.conn.execute(
            """UPDATE competitor_registry
               SET role='retired', retired_at_jst=?, retire_reason=?, updated_at_jst=?
               WHERE competitor_id=?""",
            (ts_iso, reason or why, ts_iso, incumbent_id),
        )
        store.conn.execute(
            """INSERT INTO competitor_registry (
                   competitor_id, group_unit, name, role, replaces_id, effective_from_jst,
                   relevance_score, approved_pool, updated_at_jst
               ) VALUES (?, COALESCE((SELECT group_unit FROM competitor_registry WHERE competitor_id=?), 'UNKNOWN'),
                         ?, 'active', ?, ?, ?, 1, ?)
               ON CONFLICT(competitor_id) DO UPDATE SET
                   role='active', replaces_id=excluded.replaces_id,
                   effective_from_jst=excluded.effective_from_jst,
                   relevance_score=excluded.relevance_score, updated_at_jst=excluded.updated_at_jst""",
            (candidate_id, incumbent_id, candidate_id, incumbent_id, ts_iso, candidate_score, ts_iso),
        )
        store.conn.commit()

    return {
        "decision": decision,
        "candidate_id": candidate_id,
        "incumbent_id": incumbent_id,
        "shadow_observations": total,
        "shadow_usable_coverage": round(coverage, 3),
        "candidate_score": candidate_score,
        "incumbent_score": incumbent_score,
        "effective_at_jst": ts_iso if decision.startswith("PROMOTE") else None,
        "rollback_to_id": incumbent_id if decision.startswith("PROMOTE") else None,
        "history_merged": False,
        "reason": why,
    }
