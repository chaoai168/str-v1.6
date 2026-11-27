"""Source adapter interfaces, policy guards, and concrete authorized adapters.

Enforces:
- Airbnb and Booking.com are NOT authorized scraping targets by default.
- Never rotates IPs, spoofs identity, or bypasses CAPTCHA/access controls.
- Distinguishes transient errors (retry with bounded backoff & Retry-After) from
  hard blocks (stop source, fall back only to an already-authorized alternate source
  matching exact unit & quote conditions, otherwise retain last verified result).
"""
from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import urlparse
import urllib.request

from .models import (
    CompetitorSpec,
    DISALLOWED_DEFAULT_SCRAPE_DOMAINS,
    HOTEL_EXACT_PARTY,
    RawQuoteObservation,
    hotel_observation_identity,
    now_jst,
    to_jst_iso,
)


class TransientSourceError(Exception):
    """Network timeout, 5xx, browser crash, or 429 rate limit with optional Retry-After."""
    def __init__(self, message: str, retry_after_seconds: Optional[int] = None):
        super().__init__(message)
        self.retry_after_seconds = retry_after_seconds


class HardSourceBlockError(Exception):
    """CAPTCHA, explicit access denial, expired authorization, or persistent block."""
    def __init__(self, reason: str, message: str):
        super().__init__(message)
        self.reason = reason  # CAPTCHA | ACCESS_DENIED | AUTH_EXPIRED | PERSISTENT_BLOCK


class SourceAdapter:
    source_id: str = "base"

    def supports(self, spec: CompetitorSpec) -> bool:
        raise NotImplementedError

    def fetch_quote(self, spec: CompetitorSpec, arrival_date: str) -> RawQuoteObservation:
        raise NotImplementedError


class ManualIntakeAdapter(SourceAdapter):
    """Path C: Validated intake from operator/VA structured JSON/JSONL quote packages."""
    def __init__(self, records: dict[tuple[str, str], RawQuoteObservation], source_id: str = "manual_intake"):
        self.source_id = source_id
        self._records = records

    @classmethod
    def from_json_file(cls, path: str | Path, source_id: str = "manual_intake") -> "ManualIntakeAdapter":
        raw_list = json.loads(Path(path).read_text())
        records: dict[tuple[str, str], RawQuoteObservation] = {}
        for item in raw_list:
            obs = RawQuoteObservation(**item)
            records[(obs.observed_unit_id, obs.arrival_date)] = obs
        return cls(records, source_id=source_id)

    def supports(self, spec: CompetitorSpec) -> bool:
        return True

    def fetch_quote(self, spec: CompetitorSpec, arrival_date: str) -> RawQuoteObservation:
        for key_id in (spec.availability_identity, spec.price_identity):
            if (key_id, arrival_date) in self._records:
                return self._records[(key_id, arrival_date)]
        raise KeyError(f"No intake observation for {spec.availability_identity} on {arrival_date}")


class RakutenTravelApiAdapter(SourceAdapter):
    """Path A: Official Rakuten Travel VacantHotelSearch API v20170426 (free authorized API).

    Covers exact Rakuten room types (e.g. rakuten:172766:1fff and rakuten:172766:23fff)
    by matching roomBasicInfo.roomClass against f_syu.
    """
    BASE_URL = "https://openapi.rakuten.co.jp/engine/api/Travel/VacantHotelSearch/20170426"

    def __init__(self, application_id: str, access_key: str, http_get: Optional[Callable[[str], dict[str, Any]]] = None):
        self.source_id = "rakuten_api"
        self.application_id = application_id
        self.access_key = access_key
        self._http_get = http_get

    def supports(self, spec: CompetitorSpec) -> bool:
        return spec.price_identity.startswith("rakuten:")

    def fetch_quote(self, spec: CompetitorSpec, arrival_date: str) -> RawQuoteObservation:
        if not self.supports(spec):
            raise HardSourceBlockError("ACCESS_DENIED", f"Rakuten API does not cover {spec.price_identity}")
        if not self.application_id or not self.access_key:
            raise HardSourceBlockError("AUTH_EXPIRED", "Rakuten applicationId/accessKey not configured.")

        _, hotel_no, room_code = spec.price_identity.split(":")
        from datetime import date, timedelta
        checkout_date = (date.fromisoformat(arrival_date) + timedelta(days=1)).isoformat()
        url = (
            f"{self.BASE_URL}?format=json&applicationId={self.application_id}"
            f"&accessKey={self.access_key}&hotelNo={hotel_no}"
            f"&checkinDate={arrival_date}&checkoutDate={checkout_date}"
            f"&adultNum={spec.target_adults}&roomNum=1&responseType=large"
        )
        ts = to_jst_iso(now_jst())

        if self._http_get is not None:
            payload = self._http_get(url)
        else:
            req = urllib.request.Request(url, headers={"Accept": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=15) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    # Rakuten returns 404 when no vacant rooms match the exact criteria
                    return RawQuoteObservation(
                        source_id=self.source_id,
                        source_ref=f"rakuten_api:hotel={hotel_no}:room={room_code}",
                        observed_at_jst=ts,
                        observed_unit_id=spec.price_identity,
                        observed_property_name=spec.name,
                        arrival_date=arrival_date,
                        checkout_date=None,
                        nights=None,
                        adults=spec.target_adults,
                        children=spec.target_children,
                        currency="JPY",
                        availability_status="X",
                        evidence_summary="Rakuten VacantHotelSearch API returned 404 (no vacant room for requested party/date).",
                    )
                if e.code in (401, 403):
                    raise HardSourceBlockError("AUTH_EXPIRED", f"Rakuten API HTTP {e.code}")
                if e.code == 429:
                    ra = int(e.headers.get("Retry-After", "5"))
                    raise TransientSourceError("Rakuten API rate limited (429)", retry_after_seconds=ra)
                raise TransientSourceError(f"Rakuten API HTTP {e.code}")

        # Filter returned roomInfo strictly by exact roomClass == room_code
        matched_rates: list[int] = []
        matched_name = ""
        for h in payload.get("hotels", []):
            blocks = h.get("hotel", [])
            for b in blocks:
                room_info = b.get("roomInfo")
                if not room_info:
                    continue
                basic = next((x["roomBasicInfo"] for x in room_info if "roomBasicInfo" in x), {})
                daily = next((x["dailyCharge"] for x in room_info if "dailyCharge" in x), {})
                rc = str(basic.get("roomClass", "")).strip().lower()
                if rc == room_code.lower():
                    charge = daily.get("rakutenCharge")
                    charge_flag = daily.get("chargeFlag", 1)
                    if isinstance(charge, (int, float)) and charge > 0:
                        total = int(charge) * spec.target_adults if charge_flag == 0 else int(charge)
                        matched_rates.append(total)
                        matched_name = str(basic.get("roomName", spec.name))

        if not matched_rates:
            return RawQuoteObservation(
                source_id=self.source_id,
                source_ref=f"rakuten_api:hotel={hotel_no}:room={room_code}",
                observed_at_jst=ts,
                observed_unit_id=spec.price_identity,
                observed_property_name=spec.name,
                arrival_date=arrival_date,
                checkout_date=None,
                nights=None,
                adults=spec.target_adults,
                children=spec.target_children,
                currency="JPY",
                availability_status="X",
                evidence_summary=f"Hotel returned plans, but exact roomClass '{room_code}' not offered for {spec.target_adults} adults.",
            )

        best_total = min(matched_rates)
        return RawQuoteObservation(
            source_id=self.source_id,
            source_ref=f"rakuten_api:hotel={hotel_no}:room={room_code}",
            observed_at_jst=ts,
            observed_unit_id=spec.price_identity,
            observed_property_name=matched_name or spec.name,
            arrival_date=arrival_date,
            checkout_date=checkout_date,
            nights=1,
            adults=spec.target_adults,
            children=spec.target_children,
            currency="JPY",
            availability_status="A",
            gross_stay_total_jpy=best_total,
            accommodation_subtotal_jpy=best_total,
            cleaning_included_in_gross=False,
            evidence_summary=f"Rakuten VacantHotelSearch exact roomClass={room_code}, lowest eligible plan total ¥{best_total:,}.",
        )


class AuthorizedBrowserAdapter(SourceAdapter):
    """Path B: Isolated cloud browser — HARD-GATED to explicitly authorized domains only.

    Refuses Airbnb and Booking.com by default; never attempts CAPTCHA bypass or IP rotation.
    """
    def __init__(self, explicitly_authorized_domains: set[str]):
        self.source_id = "authorized_browser"
        self.authorized_domains = {d.lower() for d in explicitly_authorized_domains}

    def assert_domain_authorized(self, url: str) -> None:
        host = (urlparse(url).hostname or "").lower()
        for blocked in DISALLOWED_DEFAULT_SCRAPE_DOMAINS:
            if host == blocked or host.endswith("." + blocked):
                if host not in self.authorized_domains:
                    raise HardSourceBlockError(
                        "ACCESS_DENIED",
                        f"Automated browser access to '{host}' is prohibited without explicit written authorization.",
                    )
        if not any(host == d or host.endswith("." + d) for d in self.authorized_domains):
            raise HardSourceBlockError(
                "ACCESS_DENIED",
                f"Domain '{host}' is not in the explicit automated-access allowlist.",
            )

    def supports(self, spec: CompetitorSpec) -> bool:
        try:
            self.assert_domain_authorized(spec.url)
            return True
        except HardSourceBlockError:
            return False

    def fetch_quote(self, spec: CompetitorSpec, arrival_date: str) -> RawQuoteObservation:
        self.assert_domain_authorized(spec.url)
        raise NotImplementedError("Browser fetcher requires a domain-specific authorized Playwright handler.")
