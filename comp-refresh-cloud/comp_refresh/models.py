"""Data models, constants, and workbook identity rules matching Price Engine V1.2."""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone, timedelta
import hashlib
import json
import re
from typing import Any, Optional

JST = timezone(timedelta(hours=9))
LIVE_WORKBOOK_ID = "1piSyHlhilPp55PekERBCfpqvAE87Cub6LMW97qinomo"

# Unauthorized scraping targets by default — never automated without signed authorization
DISALLOWED_DEFAULT_SCRAPE_DOMAINS = (
    "airbnb.com",
    "airbnb.jp",
    "airbnb.com.au",
    "airbnb.co.uk",
    "booking.com",
)

# Valid Comp_Avail status codes matching workbook contract
VALID_AVAIL_STATUSES = ("A", "X", "CI", "U")

# Owner-approved exact-party hotel exceptions matching WorkbookSchema.js
HOTEL_EXACT_PARTY: dict[str, dict[str, Any]] = {
    "rakuten:172766:1fff": {
        "unit": "LAVENDER",
        "party": 7,
        "booking_room_id": "446085203",
        "room_label": "Family Suite 60sqm / Rakuten 1fff",
    },
    "rakuten:172766:23fff": {
        "unit": "LAVENDER",
        "party": 7,
        "booking_room_id": "446085201",
        "room_label": "King Suite with Spa Bath 91sqm / Rakuten 23fff",
    },
    "booking:1601562406": {
        "unit": "LARC201",
        "party": 3,
        "booking_room_id": "1601562406",
        "shared": "LARC303",
        "room_label": "B2 Superior Studio",
    },
}


def now_jst() -> datetime:
    return datetime.now(JST)


def to_jst_iso(dt: datetime) -> str:
    return dt.astimezone(JST).isoformat(timespec="milliseconds")


def parse_timestamp_ms(value: Any) -> Optional[int]:
    """Parse explicit timestamps matching NightlyHeatMap.js compObservedAt_."""
    if value is None:
        return None
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=JST)
        return int(dt.timestamp() * 1000)
    if isinstance(value, (int, float)) and value >= 100_000_000_000:
        return int(value)
    text = str(value).strip()
    if not text:
        return None
    if re.match(r"^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$", text):
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
            return int(dt.timestamp() * 1000)
        except ValueError:
            return None
    m = re.match(r"^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?) (AEDT|AEST|JST)$", text)
    if m:
        offsets = {"AEDT": "+11:00", "AEST": "+10:00", "JST": "+09:00"}
        dt = datetime.fromisoformat(f"{m.group(1)}T{m.group(2)}{offsets[m.group(3)]}")
        return int(dt.timestamp() * 1000)
    return None


def competitor_identity(url: str, name: str = "", provenance: str = "") -> str:
    """Stable room identity matching WorkbookSchema.js competitorIdentity_."""
    text = str(url or "").strip()
    m = re.match(r"^https?://(?:www\.)?airbnb\.[^/]+/rooms/(\d+)", text, re.I)
    if m:
        return m.group(1)
    m = re.match(r"^https?://hotel\.travel\.rakuten\.co\.jp/hotelinfo/(?:plan|room)/(\d+)", text, re.I)
    if m:
        rm = re.search(r"[?&]f_syu=([a-z0-9]+)", text, re.I)
        if not rm:
            raise ValueError(f"Rakuten competitor needs an explicit room type: {name}")
        return f"rakuten:{m.group(1)}:{rm.group(1).lower()}"
    if re.match(r"^https?://(?:www\.)?booking\.com/", text, re.I):
        in_url = re.search(r"[?&#](?:room_id|roomid|room_type_id|selected_room_type)=(\d+)", text, re.I)
        in_note = re.search(r"\bBooking(?:\.com)?\s+room(?:\s*ID)?\s*[:=#]?\s*(\d{6,})", str(provenance or ""), re.I)
        if in_url and in_note and in_url.group(1) != in_note.group(1):
            raise ValueError(f"Conflicting Booking room identity: {name}")
        room = in_url or in_note
        if not room:
            raise ValueError(f"Booking competitor needs verified room ID provenance: {name}")
        return f"booking:{room.group(1)}"
    if re.match(r"^https?:", text, re.I):
        raise ValueError(f"Unsupported/unverified competitor room identity: {name} {text}")
    return ""


def hotel_observation_identity(listing_id: str) -> str:
    key = str(listing_id)
    for canonical, cfg in HOTEL_EXACT_PARTY.items():
        if key == canonical or key == cfg["booking_room_id"]:
            return canonical
    return key


@dataclass(frozen=True)
class CompetitorSpec:
    """Canonical specification of one competitor discovered from workbook."""
    group_unit: str               # e.g. TOKINOMA, LAVENDER, LARC201, PIER6-101
    shared_units: tuple[str, ...] # e.g. ('LARC201', 'LARC303')
    city: str                     # Furano | Sapporo | Otaru
    slot: int                     # 1-based slot inside group
    name: str                     # Exact row label in D_Comps / RQ_Comp
    url: str                      # Exact URL in RQ_Comp col B
    price_identity: str           # Identity used in RQ_Comp (parent for Nordic/Obligard)
    availability_identity: str    # Identity used in Comp_Avail / Heatmap (child for Nordic/Obligard)
    rq_row: int                   # 1-based row in RQ_Comp
    cal_row: int                  # 1-based row in Calendar
    median_row_rq: int            # 1-based median row in RQ_Comp
    target_adults: int            # Quoted guest count from RQ_Comp median D / D_Prices Base guests
    target_children: int = 0
    comp_rate_base: Optional[int] = None   # Competitor's own base guests (RQ_Comp col D) — DO NOT use as search party!
    configured_cleaning_jpy: Optional[int] = None
    extra_guest_fee_jpy: Optional[int] = None
    min_stay_hint: str = "1"
    is_hotel_exact_party: bool = False
    primary_source: str = "manual_intake"
    alternate_sources: tuple[str, ...] = ()
    currency: str = "JPY"

    def quote_conditions_hash(self) -> str:
        payload = {
            "price_id": self.price_identity,
            "avail_id": self.availability_identity,
            "adults": self.target_adults,
            "children": self.target_children,
            "currency": self.currency,
            "hotel_exact": self.is_hotel_exact_party,
        }
        return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:16]


@dataclass
class RawQuoteObservation:
    """Raw observation emitted by an authorized source adapter (API, feed, or manual intake)."""
    source_id: str                       # e.g. 'rakuten_api', 'manual_intake', 'licensed_feed'
    source_ref: str                      # URL, API request ID, or intake batch ID
    observed_at_jst: str                 # ISO 8601 with explicit +09:00 offset
    observed_unit_id: str                # Exact room/unit ID returned by source
    observed_property_name: str          # Room/listing title from source for mismatch checks
    arrival_date: str                    # YYYY-MM-DD (JST)
    checkout_date: Optional[str]         # YYYY-MM-DD (JST) if quoted
    nights: Optional[int]                # 1 where permitted, else shortest eligible stay
    adults: int                          # Actual quoted adults
    children: int                        # Actual quoted children
    currency: str                        # Must be 'JPY'
    availability_status: str             # 'A' | 'X' | 'CI' | 'U'
    gross_stay_total_jpy: Optional[int] = None
    accommodation_subtotal_jpy: Optional[int] = None
    mandatory_charges_jpy: Optional[int] = None
    observed_cleaning_jpy: Optional[int] = None
    cleaning_included_in_gross: Optional[bool] = None
    rate_restrictions: str = ""
    cancellation_terms: str = ""
    price_reliable: bool = True
    price_unreliable_reason: str = ""
    evidence_summary: str = ""
    raw_payload: dict[str, Any] = field(default_factory=dict)
    is_parent_fallback: bool = False
    clicked_reserve: bool = False        # Guard invariant: MUST always be False!


@dataclass
class NormalizedObservation:
    """Validated, normalized observation ready for durable storage and single-date Sheets write."""
    observation_id: str
    run_id: str
    source_id: str
    source_ref: str
    group_unit: str
    slot: int
    competitor_name: str
    price_identity: str
    availability_identity: str
    arrival_date: str
    checkout_date: Optional[str]
    nights: Optional[int]
    quoted_adults: int
    quoted_children: int
    currency: str
    availability_status: str             # A | X | CI | U
    price_reliability: str               # verified | unreliable | not_applicable
    gross_stay_total_jpy: Optional[int]
    mandatory_charges_jpy: Optional[int]
    cleaning_component_jpy: Optional[int]
    cleaning_source: str                 # observed | configured | none
    raw_nightly_jpy: Optional[int]       # Written to RQ_Comp (accommodation-only, unnormalized for guest diff!)
    expected_calendar_jpy: Optional[int] # Expected Calendar value after Calendar applies guest diff ONCE
    rq_cell_value: Any                   # int | 'NA' | 'NR' | ''
    rq_cell_note: str
    observed_at_jst: str
    rate_restrictions: str
    cancellation_terms: str
    evidence_hash: str
    validation_warnings: list[str] = field(default_factory=list)
    rejected_reason: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
