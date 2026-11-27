"""Quote validation, cleaning normalization, and RQ_Comp cell formatting.

Enforces:
- Exact unit/room identity (rejects parent-property fallback, neighbouring unit, wrong room)
- Exact arrival/checkout date, stay length, adults/children, JPY currency
- Never clicking Reserve
- Default normalization: (gross_stay_total - one_applicable_cleaning) / nights ONLY when
  confirmed included; never deducts twice; never invents a breakdown
- Never applies Calendar's (target - compbase) * extrafee guest adjustment twice
- Separates availability status (A / X / CI / U) from price reliability
- Keeps unknown/failed/mismatched observations as 'U', never 'X'
"""
from __future__ import annotations

from datetime import date, timedelta
import hashlib
import json
import uuid
from typing import Optional

from .models import (
    CompetitorSpec,
    NormalizedObservation,
    RawQuoteObservation,
    VALID_AVAIL_STATUSES,
    HOTEL_EXACT_PARTY,
    hotel_observation_identity,
    parse_timestamp_ms,
)


def _date_diff_nights(checkin: str, checkout: str) -> int:
    d1 = date.fromisoformat(checkin)
    d2 = date.fromisoformat(checkout)
    return (d2 - d1).days


def _matches_expected_unit(spec: CompetitorSpec, observed_id: str) -> bool:
    obs = str(observed_id or "").strip()
    if not obs:
        return False
    allowed = {spec.price_identity, spec.availability_identity}
    if spec.is_hotel_exact_party:
        canon = hotel_observation_identity(spec.price_identity)
        allowed.add(canon)
        cfg = HOTEL_EXACT_PARTY.get(canon)
        if cfg and cfg.get("booking_room_id"):
            allowed.add(cfg["booking_room_id"])
    return obs in allowed


def _build_evidence_hash(raw: RawQuoteObservation) -> str:
    digest_obj = {
        "source_id": raw.source_id,
        "source_ref": raw.source_ref,
        "observed_at_jst": raw.observed_at_jst,
        "observed_unit_id": raw.observed_unit_id,
        "arrival_date": raw.arrival_date,
        "checkout_date": raw.checkout_date,
        "nights": raw.nights,
        "adults": raw.adults,
        "children": raw.children,
        "currency": raw.currency,
        "availability_status": raw.availability_status,
        "gross_stay_total_jpy": raw.gross_stay_total_jpy,
        "accommodation_subtotal_jpy": raw.accommodation_subtotal_jpy,
        "observed_cleaning_jpy": raw.observed_cleaning_jpy,
        "raw_payload": raw.raw_payload,
    }
    return hashlib.sha256(json.dumps(digest_obj, sort_keys=True, default=str).encode()).hexdigest()


def _make_unknown(
    spec: CompetitorSpec,
    raw: RawQuoteObservation,
    run_id: str,
    reason: str,
) -> NormalizedObservation:
    """Convert any mismatch, missing room, stale UI, or failure into U (never X!)."""
    obs_id = f"obs-{uuid.uuid4().hex[:12]}"
    ev_hash = _build_evidence_hash(raw)
    if spec.is_hotel_exact_party:
        hotel_cfg = HOTEL_EXACT_PARTY[hotel_observation_identity(spec.price_identity)]
        note = (
            f"Fresh hotel observation {raw.observed_at_jst}; run {run_id}. "
            f"Exact room {hotel_cfg['booking_room_id']}; {hotel_cfg['room_label']}; "
            f"Check-in {spec.arrival_date if hasattr(spec, 'arrival_date') else raw.arrival_date}; "
            f"searched {spec.target_adults} adults, {spec.target_children} children, 1 room; JPY. "
            f"Status unknown. Reason: {reason}. Source {raw.source_ref}. Reserve not pressed."
        )
        rq_val = ""
    else:
        note = (
            f"{spec.name} | {spec.group_unit} | exact ID {spec.availability_identity} | "
            f"Arrival {raw.arrival_date} | Status U (unknown — excluded from occupancy proxy). "
            f"Reason: {reason} | {spec.target_adults} adults, JPY | "
            f"Original observation: {raw.observed_at_jst} | Run {run_id} | "
            f"Source {raw.source_ref} | Evidence {ev_hash[:12]}"
        )
        rq_val = ""  # Blank avoids Calendar 'REVIEW: raw quote' and never fabricates a price

    return NormalizedObservation(
        observation_id=obs_id,
        run_id=run_id,
        source_id=raw.source_id,
        source_ref=raw.source_ref,
        group_unit=spec.group_unit,
        slot=spec.slot,
        competitor_name=spec.name,
        price_identity=spec.price_identity,
        availability_identity=spec.availability_identity,
        arrival_date=raw.arrival_date,
        checkout_date=raw.checkout_date,
        nights=raw.nights,
        quoted_adults=spec.target_adults,
        quoted_children=spec.target_children,
        currency="JPY",
        availability_status="U",
        price_reliability="not_applicable",
        gross_stay_total_jpy=raw.gross_stay_total_jpy,
        mandatory_charges_jpy=raw.mandatory_charges_jpy,
        cleaning_component_jpy=None,
        cleaning_source="none",
        raw_nightly_jpy=None,
        expected_calendar_jpy=None,
        rq_cell_value=rq_val,
        rq_cell_note=note,
        observed_at_jst=raw.observed_at_jst,
        rate_restrictions=raw.rate_restrictions,
        cancellation_terms=raw.cancellation_terms,
        evidence_hash=ev_hash,
        validation_warnings=[reason],
        rejected_reason=reason,
    )


def validate_and_normalize(
    spec: CompetitorSpec,
    expected_arrival_date: str,
    raw: RawQuoteObservation,
    run_id: str,
) -> NormalizedObservation:
    """Validate raw quote against exact competitor & itinerary rules and compute raw nightly JPY."""
    if raw.clicked_reserve:
        raise RuntimeError("SAFETY INVARIANT VIOLATION: Source adapter reported clicking Reserve!")

    if parse_timestamp_ms(raw.observed_at_jst) is None:
        return _make_unknown(spec, raw, run_id, f"Invalid or missing explicit JST timestamp: {raw.observed_at_jst!r}")

    if raw.is_parent_fallback:
        return _make_unknown(
            spec,
            raw,
            run_id,
            f"Rejected parent-property fallback quote (observed_unit_id={raw.observed_unit_id!r}); exact child unit {spec.availability_identity} required.",
        )

    if not _matches_expected_unit(spec, raw.observed_unit_id):
        return _make_unknown(
            spec,
            raw,
            run_id,
            f"Wrong room/unit ID: expected {spec.availability_identity} (or {spec.price_identity}), got {raw.observed_unit_id!r} ({raw.observed_property_name}).",
        )

    if raw.arrival_date != expected_arrival_date:
        return _make_unknown(
            spec,
            raw,
            run_id,
            f"Stale/mismatched arrival date: expected {expected_arrival_date}, got {raw.arrival_date}.",
        )

    if raw.adults != spec.target_adults or raw.children != spec.target_children:
        return _make_unknown(
            spec,
            raw,
            run_id,
            f"Quoted party mismatch: expected {spec.target_adults}A/{spec.target_children}C, got {raw.adults}A/{raw.children}C.",
        )

    if str(raw.currency or "").upper() != spec.currency:
        return _make_unknown(
            spec,
            raw,
            run_id,
            f"Currency mismatch: expected {spec.currency}, got {raw.currency!r}.",
        )

    status = str(raw.availability_status or "").strip().upper()
    if status not in VALID_AVAIL_STATUSES:
        return _make_unknown(spec, raw, run_id, f"Unrecognized availability status: {status!r}.")

    obs_id = f"obs-{uuid.uuid4().hex[:12]}"
    ev_hash = _build_evidence_hash(raw)

    # Non-available statuses: X, CI, U
    if status in ("X", "CI", "U"):
        if spec.is_hotel_exact_party:
            hotel_cfg = HOTEL_EXACT_PARTY[hotel_observation_identity(spec.price_identity)]
            status_word = "unavailable" if status == "X" else "unknown"
            note = (
                f"Fresh hotel observation {raw.observed_at_jst}; run {run_id}. "
                f"Exact room {hotel_cfg['booking_room_id']}; {hotel_cfg['room_label']}; "
                f"Check-in {raw.arrival_date}; searched {spec.target_adults} adults, "
                f"{spec.target_children} children, 1 room; JPY. Status {status_word}. "
                f"{raw.evidence_summary or 'Channel explicitly unavailable (proxy, not booked occupancy).'} "
                f"Source {raw.source_ref}. Reserve not pressed."
            )
            rq_val: object = ""  # Hotel Calendar formula rejects 'NA'/'NR' with REVIEW: raw quote; blank is clean!
        else:
            if status == "X":
                rq_val = "NA"
                desc = "Explicitly unavailable for check-in (X is availability proxy, not proof of booking)."
            elif status == "CI":
                rq_val = ""  # Avoids Calendar 'REVIEW: raw quote' while Comp_Avail stores exact 'CI'
                desc = "Checkout-only / no check-in allowed (CI; excluded from Heatmap denominator)."
            else:
                rq_val = ""
                desc = "Unknown availability (U; excluded from Heatmap denominator)."
            note = (
                f"{spec.name} | {spec.group_unit} | exact ID {spec.availability_identity} | "
                f"Arrival {raw.arrival_date} | Status {status}: {desc} "
                f"{raw.evidence_summary} | {spec.target_adults} adults, JPY | "
                f"Original observation: {raw.observed_at_jst} | Run {run_id} | "
                f"Source {raw.source_ref} | Evidence {ev_hash[:12]}"
            )

        return NormalizedObservation(
            observation_id=obs_id,
            run_id=run_id,
            source_id=raw.source_id,
            source_ref=raw.source_ref,
            group_unit=spec.group_unit,
            slot=spec.slot,
            competitor_name=spec.name,
            price_identity=spec.price_identity,
            availability_identity=spec.availability_identity,
            arrival_date=raw.arrival_date,
            checkout_date=None,
            nights=None,
            quoted_adults=spec.target_adults,
            quoted_children=spec.target_children,
            currency=spec.currency,
            availability_status=status,
            price_reliability="not_applicable",
            gross_stay_total_jpy=None,
            mandatory_charges_jpy=None,
            cleaning_component_jpy=None,
            cleaning_source="none",
            raw_nightly_jpy=None,
            expected_calendar_jpy=None,
            rq_cell_value=rq_val,
            rq_cell_note=note,
            observed_at_jst=raw.observed_at_jst,
            rate_restrictions=raw.rate_restrictions,
            cancellation_terms=raw.cancellation_terms,
            evidence_hash=ev_hash,
        )

    # Status == 'A' (Confirmed Available!)
    warnings: list[str] = []
    # Validate stay dates / nights
    nights = raw.nights
    if raw.checkout_date:
        computed_nights = _date_diff_nights(raw.arrival_date, raw.checkout_date)
        if computed_nights <= 0:
            return _make_unknown(
                spec,
                raw,
                run_id,
                f"Invalid checkout date {raw.checkout_date} for arrival {raw.arrival_date}.",
            )
        if nights is not None and nights != computed_nights:
            return _make_unknown(
                spec,
                raw,
                run_id,
                f"Nights mismatch: checkout implies {computed_nights}, payload says {nights}.",
            )
        nights = computed_nights
    elif nights is None or nights <= 0:
        # Confirmed available, but stay quote is missing/unreliable -> keep A, mark price unreliable!
        return _make_available_unreliable_price(
            spec, raw, run_id, obs_id, ev_hash, "Available on calendar, but missing valid stay length / quote."
        )

    if not raw.price_reliable:
        return _make_available_unreliable_price(
            spec,
            raw,
            run_id,
            obs_id,
            ev_hash,
            raw.price_unreliable_reason or "Price flagged unreliable by source validation.",
        )

    # Compute accommodation-only raw nightly rate WITHOUT double-deducting cleaning
    cleaning_component: Optional[int] = None
    cleaning_source = "none"
    raw_nightly: Optional[int] = None

    if raw.accommodation_subtotal_jpy is not None and raw.accommodation_subtotal_jpy > 0:
        # Source explicitly gave accommodation-only subtotal (cleaning NOT inside it -> never deduct again!)
        raw_nightly = round(raw.accommodation_subtotal_jpy / nights)
        if raw.observed_cleaning_jpy is not None:
            cleaning_component = int(raw.observed_cleaning_jpy)
            cleaning_source = "observed"
        elif spec.configured_cleaning_jpy is not None:
            cleaning_component = int(spec.configured_cleaning_jpy)
            cleaning_source = "configured"
        calc_note = (
            f"Accommodation subtotal ¥{raw.accommodation_subtotal_jpy:,} / {nights}n = ¥{raw_nightly:,}/n "
            f"(cleaning excluded by source; not deducted twice)."
        )
    elif raw.gross_stay_total_jpy is not None and raw.gross_stay_total_jpy > 0:
        if spec.is_hotel_exact_party:
            # Hotels: exact-party accommodation quote passed unchanged unless explicit cleaning included
            if raw.cleaning_included_in_gross is True and raw.observed_cleaning_jpy:
                cleaning_component = int(raw.observed_cleaning_jpy)
                cleaning_source = "observed"
                net_total = raw.gross_stay_total_jpy - cleaning_component
            else:
                net_total = raw.gross_stay_total_jpy
            raw_nightly = round(net_total / nights)
            calc_note = f"Hotel exact-party total ¥{raw.gross_stay_total_jpy:,} / {nights}n = ¥{raw_nightly:,}/n."
        else:
            if raw.cleaning_included_in_gross is None:
                return _make_available_unreliable_price(
                    spec,
                    raw,
                    run_id,
                    obs_id,
                    ev_hash,
                    "Gross stay total provided without confirming whether cleaning fee is included.",
                )
            if raw.cleaning_included_in_gross:
                if raw.observed_cleaning_jpy is not None:
                    cleaning_component = int(raw.observed_cleaning_jpy)
                    cleaning_source = "observed"
                elif spec.configured_cleaning_jpy is not None:
                    cleaning_component = int(spec.configured_cleaning_jpy)
                    cleaning_source = "configured"
                else:
                    return _make_available_unreliable_price(
                        spec,
                        raw,
                        run_id,
                        obs_id,
                        ev_hash,
                        "Gross total includes cleaning, but neither observed nor configured cleaning fee exists.",
                    )
                net_total = raw.gross_stay_total_jpy - cleaning_component
                if net_total <= 0:
                    return _make_available_unreliable_price(
                        spec,
                        raw,
                        run_id,
                        obs_id,
                        ev_hash,
                        f"Non-positive accommodation total after deducting cleaning (gross={raw.gross_stay_total_jpy}, clean={cleaning_component}).",
                    )
                raw_nightly = round(net_total / nights)
                calc_note = (
                    f"Displayed total ¥{raw.gross_stay_total_jpy:,} includes cleaning; "
                    f"{cleaning_source} cleaning ¥{cleaning_component:,} deducted once: "
                    f"({raw.gross_stay_total_jpy:,} - {cleaning_component:,}) / {nights} = ¥{raw_nightly:,}."
                )
            else:
                raw_nightly = round(raw.gross_stay_total_jpy / nights)
                calc_note = (
                    f"Displayed accommodation total ¥{raw.gross_stay_total_jpy:,} excludes cleaning; "
                    f"¥{raw.gross_stay_total_jpy:,} / {nights} = ¥{raw_nightly:,} (no cleaning deducted)."
                )
    else:
        return _make_available_unreliable_price(
            spec,
            raw,
            run_id,
            obs_id,
            ev_hash,
            "Confirmed available (A), but no positive price found.",
        )

    # Compute expected Calendar normalized price (applied ONCE by Calendar formula, NOT written to RQ_Comp!)
    expected_cal: Optional[int]
    if spec.is_hotel_exact_party:
        expected_cal = raw_nightly
    elif spec.comp_rate_base is not None and spec.extra_guest_fee_jpy is not None:
        expected_cal = raw_nightly + (spec.target_adults - spec.comp_rate_base) * spec.extra_guest_fee_jpy
        if expected_cal <= 0:
            warnings.append(
                f"Calendar normalized rate would be non-positive ({expected_cal}); verify comp_rate_base={spec.comp_rate_base}."
            )
    else:
        expected_cal = raw_nightly

    checkout_iso = raw.checkout_date or (date.fromisoformat(raw.arrival_date) + timedelta(days=nights)).isoformat()
    if spec.is_hotel_exact_party:
        hotel_cfg = HOTEL_EXACT_PARTY[hotel_observation_identity(spec.price_identity)]
        note = (
            f"Fresh hotel observation {raw.observed_at_jst}; run {run_id}. "
            f"Exact room {hotel_cfg['booking_room_id']}; {hotel_cfg['room_label']}; "
            f"Check-in {raw.arrival_date}; check-out {checkout_iso}; {nights} night(s); "
            f"searched {spec.target_adults} adults, {spec.target_children} children, 1 room; JPY. "
            f"Status available. {calc_note} "
            f"Mandatory charges: {raw.mandatory_charges_jpy if raw.mandatory_charges_jpy is not None else 'not itemized'}. "
            f"Restrictions: {raw.rate_restrictions or 'none noted'}. Cancellation: {raw.cancellation_terms or 'not stated'}. "
            f"Source {raw.source_ref}. Reserve not pressed."
        )
    else:
        note = (
            f"{spec.name} | {spec.group_unit} | exact ID {spec.availability_identity} | "
            f"Arrival {raw.arrival_date} | Checkout {checkout_iso}; actual {nights} night(s). "
            f"{calc_note} Mandatory charges: {raw.mandatory_charges_jpy if raw.mandatory_charges_jpy is not None else 'not itemized'}. "
            f"Restrictions: {raw.rate_restrictions or 'none'}. Cancellation: {raw.cancellation_terms or 'not stated'}. "
            f"Dates and {spec.target_adults} adults verified; Reserve not pressed. | "
            f"Original observation: {raw.observed_at_jst} | Run {run_id} | "
            f"Source {raw.source_ref} | Evidence {ev_hash[:12]}"
        )

    return NormalizedObservation(
        observation_id=obs_id,
        run_id=run_id,
        source_id=raw.source_id,
        source_ref=raw.source_ref,
        group_unit=spec.group_unit,
        slot=spec.slot,
        competitor_name=spec.name,
        price_identity=spec.price_identity,
        availability_identity=spec.availability_identity,
        arrival_date=raw.arrival_date,
        checkout_date=checkout_iso,
        nights=nights,
        quoted_adults=spec.target_adults,
        quoted_children=spec.target_children,
        currency=spec.currency,
        availability_status="A",
        price_reliability="verified",
        gross_stay_total_jpy=raw.gross_stay_total_jpy,
        mandatory_charges_jpy=raw.mandatory_charges_jpy,
        cleaning_component_jpy=cleaning_component,
        cleaning_source=cleaning_source,
        raw_nightly_jpy=raw_nightly,
        expected_calendar_jpy=expected_cal,
        rq_cell_value=raw_nightly,
        rq_cell_note=note,
        observed_at_jst=raw.observed_at_jst,
        rate_restrictions=raw.rate_restrictions,
        cancellation_terms=raw.cancellation_terms,
        evidence_hash=ev_hash,
        validation_warnings=warnings,
    )


def _make_available_unreliable_price(
    spec: CompetitorSpec,
    raw: RawQuoteObservation,
    run_id: str,
    obs_id: str,
    ev_hash: str,
    reason: str,
) -> NormalizedObservation:
    """Record confirmed availability (A) separately from unreliable price (no numeric quote written)."""
    rq_val: object = "" if spec.is_hotel_exact_party else "NR"
    if spec.is_hotel_exact_party:
        hotel_cfg = HOTEL_EXACT_PARTY[hotel_observation_identity(spec.price_identity)]
        note = (
            f"Fresh hotel observation {raw.observed_at_jst}; run {run_id}. "
            f"Exact room {hotel_cfg['booking_room_id']}; {hotel_cfg['room_label']}; "
            f"Check-in {raw.arrival_date}; searched {spec.target_adults} adults, "
            f"{spec.target_children} children, 1 room; JPY. Status available (price unreliable: {reason}). "
            f"Source {raw.source_ref}. Reserve not pressed."
        )
    else:
        note = (
            f"{spec.name} | {spec.group_unit} | exact ID {spec.availability_identity} | "
            f"Arrival {raw.arrival_date} | Status A (available), PRICE UNRELIABLE ({reason}); "
            f"stored NR without numeric quote. | {spec.target_adults} adults, JPY | "
            f"Original observation: {raw.observed_at_jst} | Run {run_id} | "
            f"Source {raw.source_ref} | Evidence {ev_hash[:12]}"
        )
    return NormalizedObservation(
        observation_id=obs_id,
        run_id=run_id,
        source_id=raw.source_id,
        source_ref=raw.source_ref,
        group_unit=spec.group_unit,
        slot=spec.slot,
        competitor_name=spec.name,
        price_identity=spec.price_identity,
        availability_identity=spec.availability_identity,
        arrival_date=raw.arrival_date,
        checkout_date=raw.checkout_date,
        nights=raw.nights,
        quoted_adults=spec.target_adults,
        quoted_children=spec.target_children,
        currency=spec.currency,
        availability_status="A",
        price_reliability="unreliable",
        gross_stay_total_jpy=raw.gross_stay_total_jpy,
        mandatory_charges_jpy=raw.mandatory_charges_jpy,
        cleaning_component_jpy=None,
        cleaning_source="none",
        raw_nightly_jpy=None,
        expected_calendar_jpy=None,
        rq_cell_value=rq_val,
        rq_cell_note=note,
        observed_at_jst=raw.observed_at_jst,
        rate_restrictions=raw.rate_restrictions,
        cancellation_terms=raw.cancellation_terms,
        evidence_hash=ev_hash,
        validation_warnings=[f"Available but price unreliable: {reason}"],
    )


def merge_preserving_prior_note(new_note: str, prior_note: str, max_chars: int = 45000) -> str:
    """Preserve prior note evidence cleanly without duplicating identical blocks."""
    new_clean = str(new_note or "").strip()
    prior_clean = str(prior_note or "").strip()
    if not prior_clean:
        return new_clean
    if prior_clean.startswith(new_clean):
        return prior_clean
    combined = f"{new_clean}\n\nPrior evidence preserved:\n{prior_clean}"
    if len(combined) > max_chars:
        combined = combined[: max_chars - 30] + "\n...[prior history truncated]"
    return combined
